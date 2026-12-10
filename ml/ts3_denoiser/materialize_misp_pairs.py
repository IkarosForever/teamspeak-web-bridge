"""Materialize PANNs-selected MISP windows as aligned noisy/clean WAV pairs.

The noisy side is the highest-RMS CSOBx3 array channel.  The clean side is a
sum of the synchronized F8N headset tracks, gated by each speaker's transcript
segments.  This keeps speech-plus-keyboard windows out of the ordinary
noise-only pool.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import statistics
from collections import Counter, defaultdict
from contextlib import ExitStack
from pathlib import PureWindowsPath

import numpy as np
import soundfile as sf
from scipy.signal import correlate, correlation_lags, resample_poly


SOURCE_RATE = 16000
SOURCE_CHANNELS = 8
SOURCE_SAMPLE_WIDTH = 4
OUTPUT_RATE = 48000
SELECTED_TIERS = {"keyboard_mouse_high", "keyboard_mouse_review"}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--scores",
        type=pathlib.Path,
        default=pathlib.Path(
            r"D:\data\manifests\keyboard-mining\misp_panns_scores.jsonl"
        ),
    )
    parser.add_argument(
        "--misp-root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting"),
    )
    parser.add_argument(
        "--output-root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\processed\misp-paired-48k"),
    )
    parser.add_argument(
        "--manifest",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\manifests\misp-paired-48k.jsonl"),
    )
    parser.add_argument("--limit", type=int)
    return parser.parse_args()


def merge_intervals(intervals: list[tuple[float, float]]) -> list[tuple[float, float]]:
    merged: list[list[float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    return [(start, end) for start, end in merged]


def session_split(session: str) -> str:
    # Hold out complete meetings so speakers, devices, and room acoustics do
    # not leak across training and evaluation.
    if session == "D229":
        return "validation"
    if session in {"B482", "S637"}:
        return "test"
    return "train"


def read_scores(path: pathlib.Path, limit: int | None) -> list[dict]:
    records = [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    selected = [row for row in records if row["selection_tier"] in SELECTED_TIERS]
    return selected[:limit] if limit else selected


def load_speaker_metadata(root: pathlib.Path, session: str) -> dict[str, dict]:
    metadata: dict[str, dict] = {}
    transcription = root / "transcription" / session
    for path in transcription.rglob("*.json"):
        records = json.loads(path.read_text(encoding="utf-8"))
        offsets: list[float] = []
        speech: list[tuple[float, float]] = []
        near_name = None
        for record in records.values():
            far = record.get("CSOBx3", {}).get("duration")
            near = record.get("F8N", {}).get("duration")
            near_file = record.get("F8N", {}).get("file")
            if not far or not near or len(far) != 2 or len(near) != 2 or not near_file:
                continue
            near_name = PureWindowsPath(near_file).name
            offsets.append(float(far[0]) - float(near[0]))
            if record.get("content", "").strip() != "<NOISE>":
                speech.append((float(far[0]), float(far[1])))
        if not near_name or not offsets:
            continue
        near_path = root / "selected-F8N" / session / near_name
        if not near_path.exists():
            raise FileNotFoundError(near_path)
        metadata[near_name] = {
            "path": near_path,
            "offset": statistics.median(offsets),
            "speech": merge_intervals(speech),
        }
    if not metadata:
        raise RuntimeError(f"no synchronized F8N tracks found for {session}")
    return metadata


def read_far_window(path: pathlib.Path, start: float, end: float) -> np.ndarray:
    start_frame = max(0, int(round(start * SOURCE_RATE)))
    frame_count = max(1, int(round((end - start) * SOURCE_RATE)))
    with path.open("rb") as source:
        source.seek(start_frame * SOURCE_CHANNELS * SOURCE_SAMPLE_WIDTH)
        raw = source.read(frame_count * SOURCE_CHANNELS * SOURCE_SAMPLE_WIDTH)
    values = np.frombuffer(raw, dtype="<i4")
    frames = values.size // SOURCE_CHANNELS
    if not frames:
        return np.zeros(frame_count, dtype=np.float32)
    channels = values[: frames * SOURCE_CHANNELS].reshape(frames, SOURCE_CHANNELS)
    rms = np.sqrt(np.mean(channels.astype(np.float64) ** 2, axis=0) + 1e-12)
    audio = channels[:, int(np.argmax(rms))].astype(np.float32) / 2147483648.0
    if audio.size < frame_count:
        audio = np.pad(audio, (0, frame_count - audio.size))
    return audio[:frame_count]


def add_headset_speech(
    output: np.ndarray,
    handle: sf.SoundFile,
    offset: float,
    intervals: list[tuple[float, float]],
    window_start: float,
    window_end: float,
) -> None:
    context = 0.05
    overlaps = merge_intervals(
        [
            (max(window_start, left - context), min(window_end, right + context))
            for left, right in intervals
            if right + context > window_start and left - context < window_end
        ]
    )
    for left, right in overlaps:
        destination = max(0, int(round((left - window_start) * SOURCE_RATE)))
        near_start = max(0, int(round((left - offset) * SOURCE_RATE)))
        count = min(len(output) - destination, int(round((right - left) * SOURCE_RATE)))
        if count <= 0:
            continue
        handle.seek(near_start)
        segment = handle.read(count, dtype="float32", always_2d=True)[:, 0]
        if segment.size < count:
            segment = np.pad(segment, (0, count - segment.size))
        fade = min(int(0.01 * SOURCE_RATE), count // 2)
        if fade:
            ramp = np.linspace(0.0, 1.0, fade, endpoint=False, dtype=np.float32)
            segment[:fade] *= ramp
            segment[-fade:] *= ramp[::-1]
        output[destination : destination + count] += segment[:count]


def align_target(noisy: np.ndarray, clean: np.ndarray) -> np.ndarray:
    active = np.abs(clean) > max(float(np.max(np.abs(clean))) * 0.01, 1e-5)
    if not np.any(active):
        return clean
    max_lag = int(round(0.1 * SOURCE_RATE))
    correlation = correlate(noisy, clean, mode="full", method="fft")
    lags = correlation_lags(noisy.size, clean.size, mode="full")
    allowed = np.abs(lags) <= max_lag
    local = correlation[allowed]
    local_lags = lags[allowed]
    peak_index = int(np.argmax(np.abs(local)))
    lag = int(local_lags[peak_index])
    polarity = -1.0 if local[peak_index] < 0 else 1.0
    shifted = np.zeros_like(clean)
    if lag > 0:
        shifted[lag:] = clean[:-lag]
    elif lag < 0:
        shifted[:lag] = clean[-lag:]
    else:
        shifted[:] = clean
    clean = shifted * polarity
    active = np.abs(clean) > max(float(np.max(np.abs(clean))) * 0.01, 1e-5)
    noisy_rms = float(np.sqrt(np.mean(noisy[active].astype(np.float64) ** 2) + 1e-12))
    clean_rms = float(np.sqrt(np.mean(clean[active].astype(np.float64) ** 2) + 1e-12))
    scale = np.clip(noisy_rms / max(clean_rms, 1e-8), 0.03, 10.0)
    return (clean * scale).astype(np.float32)


def materialize_session(
    rows: list[dict], root: pathlib.Path, output_root: pathlib.Path
) -> list[dict]:
    session = rows[0]["session"]
    speakers = load_speaker_metadata(root, session)
    output: list[dict] = []
    with ExitStack() as stack:
        handles = {
            name: stack.enter_context(sf.SoundFile(str(item["path"]), "r"))
            for name, item in speakers.items()
        }
        for row in rows:
            start = float(row["start_seconds"])
            end = float(row["end_seconds"])
            noisy = read_far_window(pathlib.Path(row["pcm_path"]), start, end)
            clean = np.zeros_like(noisy)
            for name, item in speakers.items():
                add_headset_speech(
                    clean,
                    handles[name],
                    float(item["offset"]),
                    item["speech"],
                    start,
                    end,
                )
            clean = align_target(noisy, clean)
            peak = max(float(np.max(np.abs(noisy))), float(np.max(np.abs(clean))), 1e-6)
            shared_scale = 0.75 / peak
            noisy = resample_poly(noisy * shared_scale, 3, 1).astype(np.float32)
            clean = resample_poly(clean * shared_scale, 3, 1).astype(np.float32)

            stem = f"{session}-{int(row['window_index']):05d}"
            pair_root = output_root / session
            pair_root.mkdir(parents=True, exist_ok=True)
            noisy_path = pair_root / f"{stem}-noisy.wav"
            clean_path = pair_root / f"{stem}-clean.wav"
            sf.write(noisy_path, noisy, OUTPUT_RATE, subtype="PCM_16")
            sf.write(clean_path, clean, OUTPUT_RATE, subtype="PCM_16")
            output.append(
                {
                    "path": str(noisy_path),
                    "noisy_path": str(noisy_path),
                    "clean_path": str(clean_path),
                    "role": "paired",
                    "category": "keyboard_mouse_real",
                    "split": session_split(session),
                    "source": "MISP-Meeting-CSOBx3-F8N",
                    "license": "MISP-DATASET-LICENSE-NONCOMMERCIAL-REVIEW",
                    "group_id": f"MISP-Meeting:session:{session}",
                    "sample_rate": OUTPUT_RATE,
                    "channels": 1,
                    "duration": len(noisy) / OUTPUT_RATE,
                    "selection_tier": row["selection_tier"],
                    "core_input_score": row["core_input_score"],
                    "related_click_score": row["related_click_score"],
                    "transcribed_speech_fraction": row["transcribed_speech_fraction"],
                }
            )
    return output


def main() -> int:
    args = parse_args()
    selected = read_scores(args.scores, args.limit)
    by_session: dict[str, list[dict]] = defaultdict(list)
    for row in selected:
        by_session[row["session"]].append(row)
    records: list[dict] = []
    for session in sorted(by_session):
        session_records = materialize_session(
            by_session[session], args.misp_root, args.output_root
        )
        records.extend(session_records)
        print(f"[{session}] pairs={len(session_records)}", flush=True)
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    with args.manifest.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    counts = Counter(record["split"] for record in records)
    report = {
        "manifest": str(args.manifest),
        "pairs": len(records),
        "hours": sum(float(record["duration"]) for record in records) / 3600,
        "splits": dict(counts),
    }
    args.manifest.with_suffix(".summary.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
