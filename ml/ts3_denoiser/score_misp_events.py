"""Score MISP candidate windows for keyboard and mouse acoustic events."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import pathlib
import time
from collections import Counter, defaultdict

import numpy as np
import torch
from scipy.signal import resample_poly


SOURCE_RATE = 16000
SOURCE_CHANNELS = 8
SOURCE_SAMPLE_WIDTH = 4
TARGET_RATE = 16000
CHECKPOINT_MD5 = "362fc5ff18f1d6ad2f6d464b45893f2c"
CORE_LABELS = ("Typing", "Typewriter", "Computer keyboard", "Mouse")
RELATED_LABELS = ("Clicking", "Clickety-clack")
SPEECH_LABELS = (
    "Speech",
    "Male speech, man speaking",
    "Female speech, woman speaking",
    "Conversation",
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--candidates",
        type=pathlib.Path,
        default=pathlib.Path(
            r"D:\data\manifests\keyboard-mining\misp_event_candidates_selected.csv"
        ),
    )
    parser.add_argument(
        "--checkpoint",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\models\panns\Cnn14_16k_mAP=0.438.pth"),
    )
    parser.add_argument(
        "--output-root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\manifests\keyboard-mining\misp-panns-scores"),
    )
    parser.add_argument("--window-seconds", type=float, default=10.0)
    parser.add_argument("--batch-size", type=int, default=24)
    parser.add_argument("--sessions", nargs="*")
    parser.add_argument("--device", default="cuda")
    return parser.parse_args()


def md5_file(path: pathlib.Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(4 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_model(checkpoint: pathlib.Path, device: str):
    from panns_inference.config import labels
    from panns_inference.models import Cnn14

    if md5_file(checkpoint) != CHECKPOINT_MD5:
        raise RuntimeError(f"PANNs checkpoint MD5 mismatch: {checkpoint}")
    model = Cnn14(
        sample_rate=TARGET_RATE,
        window_size=512,
        hop_size=160,
        mel_bins=64,
        fmin=50,
        fmax=8000,
        classes_num=len(labels),
    )
    # This is the official PANNs checkpoint with an MD5 verified above.
    payload = torch.load(checkpoint, map_location="cpu", weights_only=False)
    model.load_state_dict(payload["model"])
    actual_device = torch.device(device if device == "cpu" or torch.cuda.is_available() else "cpu")
    model.to(actual_device).eval()
    return model, labels, actual_device


def load_candidates(path: pathlib.Path) -> dict[str, list[dict[str, str]]]:
    grouped: dict[str, list[dict[str, str]]] = defaultdict(list)
    with path.open("r", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            grouped[row["session"]].append(row)
    return grouped


def overlap_seconds(left: float, right: float, intervals: list[tuple[float, float]]) -> float:
    return sum(max(0.0, min(right, end) - max(left, start)) for start, end in intervals)


def windows(rows: list[dict[str, str]], seconds: float):
    first = min(float(row["start_seconds"]) for row in rows)
    last = max(float(row["end_seconds"]) for row in rows)
    speech = [
        (float(row["start_seconds"]), float(row["end_seconds"]))
        for row in rows
        if row["candidate_role"] == "speech_plus_input_candidate"
    ]
    template = rows[0]
    cursor = first
    while cursor < last:
        end = min(cursor + seconds, last)
        duration = end - cursor
        speech_overlap = overlap_seconds(cursor, end, speech)
        row = dict(template)
        row["candidate_role"] = (
            "speech_plus_input_candidate"
            if speech_overlap >= 0.1
            else "isolated_input_candidate"
        )
        yield row, cursor, end, speech_overlap / duration
        cursor = end


def read_window(path: pathlib.Path, start: float, end: float, target_frames: int) -> np.ndarray:
    start_frame = max(0, int(round(start * SOURCE_RATE)))
    frame_count = max(1, int(round((end - start) * SOURCE_RATE)))
    offset = start_frame * SOURCE_CHANNELS * SOURCE_SAMPLE_WIDTH
    with path.open("rb") as source:
        source.seek(offset)
        raw = source.read(frame_count * SOURCE_CHANNELS * SOURCE_SAMPLE_WIDTH)
    audio = np.frombuffer(raw, dtype="<i4")
    complete_frames = audio.size // SOURCE_CHANNELS
    if complete_frames == 0:
        return np.zeros(target_frames, dtype=np.float32)
    audio = audio[: complete_frames * SOURCE_CHANNELS].reshape(-1, SOURCE_CHANNELS)
    rms = np.sqrt(np.mean(audio.astype(np.float64) ** 2, axis=0) + 1e-12)
    channel = audio[:, int(np.argmax(rms))].astype(np.float32) / 2147483648.0
    if SOURCE_RATE == TARGET_RATE:
        resampled = channel
    else:
        resampled = resample_poly(
            channel, TARGET_RATE, SOURCE_RATE
        ).astype(np.float32, copy=False)
    if resampled.size < target_frames:
        resampled = np.pad(resampled, (0, target_frames - resampled.size))
    return resampled[:target_frames]


def score_batch(model, device, batch: list[np.ndarray]) -> np.ndarray:
    tensor = torch.from_numpy(np.stack(batch)).to(device)
    with torch.inference_mode():
        return model(tensor, None)["clipwise_output"].cpu().numpy()


def classify(core: float, related: float) -> str:
    if core >= 0.20:
        return "keyboard_mouse_high"
    if core >= 0.08 or related >= 0.20:
        return "keyboard_mouse_review"
    return "background_or_unconfirmed"


def score_session(
    session: str,
    rows: list[dict[str, str]],
    model,
    labels: list[str],
    device,
    output: pathlib.Path,
    window_seconds: float,
    batch_size: int,
) -> None:
    marker = output.with_suffix(".complete")
    if marker.exists() and output.exists():
        print(f"[{session}] already complete", flush=True)
        return
    label_index = {label: index for index, label in enumerate(labels)}
    core_indices = [label_index[label] for label in CORE_LABELS]
    related_indices = [label_index[label] for label in RELATED_LABELS]
    speech_indices = [label_index[label] for label in SPEECH_LABELS]
    pcm = pathlib.Path(rows[0]["pcm_path"])
    target_frames = int(round(window_seconds * TARGET_RATE))
    pending_audio: list[np.ndarray] = []
    pending_meta: list[tuple[dict[str, str], float, float, int, float]] = []
    records: list[dict[str, object]] = []
    started = time.monotonic()

    def flush() -> None:
        if not pending_audio:
            return
        scores = score_batch(model, device, pending_audio)
        for values, (row, left, right, channel_window, speech_fraction) in zip(
            scores, pending_meta
        ):
            core = float(np.max(values[core_indices]))
            related = float(np.max(values[related_indices]))
            speech = float(np.max(values[speech_indices]))
            label_scores = {
                label: round(float(values[label_index[label]]), 7)
                for label in CORE_LABELS + RELATED_LABELS + SPEECH_LABELS
            }
            records.append(
                {
                    "source": row["source"],
                    "session": session,
                    "split": row["split"],
                    "candidate_role": row["candidate_role"],
                    "pcm_path": row["pcm_path"],
                    "start_seconds": round(left, 6),
                    "end_seconds": round(right, 6),
                    "duration_seconds": round(right - left, 6),
                    "window_index": channel_window,
                    "transcribed_speech_fraction": round(speech_fraction, 7),
                    "core_input_score": round(core, 7),
                    "related_click_score": round(related, 7),
                    "speech_score": round(speech, 7),
                    "selection_tier": classify(core, related),
                    "scores": label_scores,
                }
            )
        pending_audio.clear()
        pending_meta.clear()

    for index, (row, left, right, speech_fraction) in enumerate(
        windows(rows, window_seconds)
    ):
        pending_audio.append(read_window(pcm, left, right, target_frames))
        pending_meta.append((row, left, right, index, speech_fraction))
        if len(pending_audio) >= batch_size:
            flush()
    flush()
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(".partial")
    with temporary.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    temporary.replace(output)
    marker.write_text("ok\n", encoding="ascii")
    print(
        f"[{session}] windows={len(records)} elapsed={time.monotonic() - started:.1f}s",
        flush=True,
    )


def merge_outputs(root: pathlib.Path, sessions: list[str]) -> None:
    merged = root.parent / "misp_panns_scores.jsonl"
    counts: Counter[str] = Counter()
    hours: Counter[str] = Counter()
    with merged.open("w", encoding="utf-8") as output:
        for session in sessions:
            path = root / f"{session}.jsonl"
            if not path.exists():
                continue
            for line in path.read_text(encoding="utf-8").splitlines():
                record = json.loads(line)
                output.write(json.dumps(record, ensure_ascii=False) + "\n")
                tier = record["selection_tier"]
                counts[tier] += 1
                hours[tier] += float(record["duration_seconds"]) / 3600
    summary = {
        "manifest": str(merged),
        "sessions_complete": sum((root / f"{session}.complete").exists() for session in sessions),
        "sessions_expected": len(sessions),
        "tiers": {
            tier: {"windows": counts[tier], "hours": hours[tier]} for tier in sorted(counts)
        },
    }
    merged.with_suffix(".summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)


def main() -> int:
    args = parse_args()
    grouped = load_candidates(args.candidates)
    sessions = sorted(args.sessions or grouped)
    missing = [session for session in sessions if session not in grouped]
    if missing:
        raise SystemExit(f"sessions not in candidate manifest: {', '.join(missing)}")
    model, labels, device = load_model(args.checkpoint, args.device)
    for session in sessions:
        score_session(
            session,
            grouped[session],
            model,
            labels,
            device,
            args.output_root / f"{session}.jsonl",
            args.window_seconds,
            args.batch_size,
        )
    merge_outputs(args.output_root, sessions)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
