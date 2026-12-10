"""Plan and selectively download MISP-Meeting far-field sessions.

The official training archive is about 151 GiB, but its server supports HTTP
range requests.  ``remotezip`` can therefore read the ZIP central directory
and extract only the sessions selected by this script.

Transcriptions identify speech and ``<NOISE>`` spans.  Non-speech spans are
only candidates: a later acoustic event classifier must still retain keyboard
and mouse events and reject doors, coughs, fan-only spans, and other sounds.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass
from typing import Iterable


ARCHIVE_URL = "https://ai-contest-static.xfyun.cn/misp/training-CSOBx3.zip"
ARCHIVE_PREFIX = "training-CSOBx3"
CHANNELS = 8
NOISE_LABELS = {"<NOISE>", "<NOISE> ", "<NOISE>  ", "<NOISE>。", "<NOISE>."}


@dataclass
class SessionStats:
    session: str
    duration_hours: float
    speech_hours: float
    nonspeech_unique_hours: float
    nonspeech_channel_hours: float
    archive_member: str = ""
    archive_file_bytes: int = 0
    archive_compressed_bytes: int = 0


def merge_intervals(intervals: Iterable[tuple[float, float]]) -> list[list[float]]:
    merged: list[list[float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        elif end > merged[-1][1]:
            merged[-1][1] = end
    return merged


def transcript_stats(root: pathlib.Path) -> dict[str, SessionStats]:
    speech_by_session: dict[str, list[tuple[float, float]]] = defaultdict(list)
    bounds: dict[str, list[float]] = {}

    for path in root.rglob("*.json"):
        session = path.parts[-3]
        records = json.loads(path.read_text(encoding="utf-8"))
        for record in records.values():
            timing = record.get("CSOBx3", {}).get("duration")
            if not timing or len(timing) != 2:
                continue
            start, end = map(float, timing)
            if session not in bounds:
                bounds[session] = [start, end]
            else:
                bounds[session][0] = min(bounds[session][0], start)
                bounds[session][1] = max(bounds[session][1], end)
            if record.get("content", "").strip() not in {"<NOISE>"}:
                speech_by_session[session].append((start, end))

    result: dict[str, SessionStats] = {}
    for session, (start, end) in bounds.items():
        merged = merge_intervals(speech_by_session[session])
        speech_seconds = sum(b - a for a, b in merged)
        total_seconds = max(0.0, end - start)
        nonspeech_seconds = max(0.0, total_seconds - speech_seconds)
        result[session] = SessionStats(
            session=session,
            duration_hours=total_seconds / 3600.0,
            speech_hours=speech_seconds / 3600.0,
            nonspeech_unique_hours=nonspeech_seconds / 3600.0,
            nonspeech_channel_hours=nonspeech_seconds * CHANNELS / 3600.0,
        )
    return result


def attach_archive_metadata(stats: dict[str, SessionStats]) -> None:
    try:
        from remotezip import RemoteZip
    except ImportError as exc:
        raise SystemExit("Install remotezip first: py -m pip install remotezip") from exc

    with RemoteZip(ARCHIVE_URL) as archive:
        for info in archive.infolist():
            if not info.filename.lower().endswith(".pcm"):
                continue
            parts = pathlib.PurePosixPath(info.filename).parts
            if len(parts) < 2:
                continue
            session = parts[1]
            if session not in stats:
                continue
            item = stats[session]
            item.archive_member = info.filename
            item.archive_file_bytes = info.file_size
            item.archive_compressed_bytes = info.compress_size


def choose_sessions(
    stats: dict[str, SessionStats],
    target_mixed_hours: float,
    target_nonspeech_channel_hours: float,
) -> list[SessionStats]:
    candidates = [item for item in stats.values() if item.archive_member]
    candidates.sort(
        key=lambda item: (
            item.nonspeech_unique_hours / max(item.archive_compressed_bytes, 1),
            item.nonspeech_unique_hours,
        ),
        reverse=True,
    )

    selected: list[SessionStats] = []
    mixed = 0.0
    nonspeech_channels = 0.0
    for item in candidates:
        if mixed >= target_mixed_hours and nonspeech_channels >= target_nonspeech_channel_hours:
            break
        selected.append(item)
        mixed += item.duration_hours
        nonspeech_channels += item.nonspeech_channel_hours
    return selected


def write_plan(path: pathlib.Path, selected: list[SessionStats]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "source": "MISP-Meeting training-CSOBx3",
        "source_url": ARCHIVE_URL,
        "channel_count": CHANNELS,
        "counting_note": (
            "Unique timeline hours and per-channel acoustic sample hours are both reported. "
            "Non-speech spans remain candidates until keyboard/mouse event filtering."
        ),
        "selected_session_count": len(selected),
        "selected_duration_hours": sum(item.duration_hours for item in selected),
        "selected_speech_hours": sum(item.speech_hours for item in selected),
        "selected_nonspeech_unique_hours": sum(item.nonspeech_unique_hours for item in selected),
        "selected_nonspeech_channel_hours": sum(item.nonspeech_channel_hours for item in selected),
        "download_compressed_bytes": sum(item.archive_compressed_bytes for item in selected),
        "sessions": [asdict(item) for item in selected],
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def download_sessions(selected: list[SessionStats], destination: pathlib.Path) -> None:
    try:
        from remotezip import RemoteZip
    except ImportError as exc:
        raise SystemExit("Install remotezip first: py -m pip install remotezip") from exc

    destination.mkdir(parents=True, exist_ok=True)
    with RemoteZip(ARCHIVE_URL) as archive:
        for index, item in enumerate(selected, 1):
            session_dir = destination / item.session
            session_dir.mkdir(parents=True, exist_ok=True)
            target = session_dir / f"{item.session}-CSOBx3.pcm"
            partial = target.with_suffix(target.suffix + ".partial")
            if target.exists() and target.stat().st_size == item.archive_file_bytes:
                print(f"[{index}/{len(selected)}] already complete: {target}", flush=True)
                continue
            print(
                f"[{index}/{len(selected)}] downloading {item.session}: "
                f"{item.archive_compressed_bytes / 2**30:.2f} GiB compressed",
                flush=True,
            )
            try:
                with archive.open(item.archive_member) as source, partial.open("wb") as output:
                    shutil.copyfileobj(source, output, length=4 * 1024 * 1024)
                if partial.stat().st_size != item.archive_file_bytes:
                    raise IOError(
                        f"size mismatch for {item.session}: "
                        f"{partial.stat().st_size} != {item.archive_file_bytes}"
                    )
                os.replace(partial, target)
            except Exception:
                partial.unlink(missing_ok=True)
                raise


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--transcriptions",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting\transcription"),
    )
    parser.add_argument(
        "--plan",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\manifests\keyboard-mining\misp_meeting_plan.json"),
    )
    parser.add_argument("--target-mixed-hours", type=float, default=20.0)
    parser.add_argument("--target-nonspeech-channel-hours", type=float, default=40.0)
    parser.add_argument("--sessions", nargs="*", help="Download only these session IDs")
    parser.add_argument("--download", action="store_true")
    parser.add_argument(
        "--destination",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting\selected-CSOBx3"),
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.transcriptions.exists():
        print(f"Transcription directory does not exist: {args.transcriptions}", file=sys.stderr)
        return 2

    stats = transcript_stats(args.transcriptions)
    attach_archive_metadata(stats)
    if args.sessions:
        missing = sorted(set(args.sessions) - set(stats))
        if missing:
            print(f"Unknown sessions: {', '.join(missing)}", file=sys.stderr)
            return 2
        selected = [stats[session] for session in args.sessions]
    else:
        selected = choose_sessions(
            stats,
            target_mixed_hours=args.target_mixed_hours,
            target_nonspeech_channel_hours=args.target_nonspeech_channel_hours,
        )

    write_plan(args.plan, selected)
    print(
        json.dumps(
            {
                "sessions": len(selected),
                "mixed_hours": round(sum(item.duration_hours for item in selected), 3),
                "nonspeech_unique_hours": round(
                    sum(item.nonspeech_unique_hours for item in selected), 3
                ),
                "nonspeech_channel_hours": round(
                    sum(item.nonspeech_channel_hours for item in selected), 3
                ),
                "compressed_gib": round(
                    sum(item.archive_compressed_bytes for item in selected) / 2**30, 3
                ),
                "plan": str(args.plan),
            },
            ensure_ascii=False,
        ),
        flush=True,
    )
    if args.download:
        download_sessions(selected, args.destination)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
