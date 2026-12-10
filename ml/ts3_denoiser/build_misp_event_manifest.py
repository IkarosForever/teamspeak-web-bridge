"""Build leakage-safe MISP-Meeting candidate interval manifests.

MISP transcription files mark speech and ``<NOISE>`` regions but do not name
the acoustic event inside each noise region.  This tool therefore emits two
candidate pools:

* ``isolated_input_candidate``: timeline gaps with no transcribed speech.
* ``speech_plus_input_candidate``: transcribed speech regions that may also
  contain keyboard or mouse sounds.

An AudioSet event classifier and manual review must still confirm keyboard and
mouse activity before these rows enter the final training manifest.  Rows are
split by session so that channels from the same meeting cannot leak between
training and evaluation sets.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import pathlib
from collections import defaultdict
from typing import Iterable


SAMPLE_RATE = 16000
CHANNELS = 8
SAMPLE_FORMAT = "s32le"
SOURCE = "MISP-Meeting-CSOBx3"


def merge_intervals(
    intervals: Iterable[tuple[float, float]], gap_seconds: float = 0.0
) -> list[list[float]]:
    merged: list[list[float]] = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if not merged or start > merged[-1][1] + gap_seconds:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    return merged


def complement_intervals(
    start: float, end: float, occupied: Iterable[tuple[float, float]]
) -> list[list[float]]:
    result: list[list[float]] = []
    cursor = start
    for left, right in merge_intervals(occupied):
        left = max(start, left)
        right = min(end, right)
        if left > cursor:
            result.append([cursor, left])
        cursor = max(cursor, right)
    if cursor < end:
        result.append([cursor, end])
    return result


def session_split(session: str) -> str:
    bucket = int(hashlib.sha256(session.encode("ascii")).hexdigest()[:8], 16) % 100
    if bucket < 80:
        return "train"
    if bucket < 90:
        return "validation"
    return "test"


def read_timeline(
    transcription_root: pathlib.Path,
) -> tuple[dict[str, list[tuple[float, float]]], dict[str, list[float]]]:
    speech: dict[str, list[tuple[float, float]]] = defaultdict(list)
    bounds: dict[str, list[float]] = {}

    for path in transcription_root.rglob("*.json"):
        relative = path.relative_to(transcription_root)
        if len(relative.parts) < 2:
            continue
        session = relative.parts[0]
        records = json.loads(path.read_text(encoding="utf-8"))
        for record in records.values():
            timing = record.get("CSOBx3", {}).get("duration")
            if not timing or len(timing) != 2:
                continue
            start, end = map(float, timing)
            if end <= start:
                continue
            if session not in bounds:
                bounds[session] = [start, end]
            else:
                bounds[session][0] = min(bounds[session][0], start)
                bounds[session][1] = max(bounds[session][1], end)
            if record.get("content", "").strip() != "<NOISE>":
                speech[session].append((start, end))
    return speech, bounds


def build_rows(
    transcription_root: pathlib.Path,
    pcm_root: pathlib.Path,
    downloaded_only: bool,
    min_seconds: float,
    session_filter: set[str] | None = None,
) -> list[dict[str, object]]:
    speech_by_session, bounds = read_timeline(transcription_root)
    rows: list[dict[str, object]] = []

    for session in sorted(bounds):
        if session_filter is not None and session not in session_filter:
            continue
        pcm = pcm_root / session / f"{session}-CSOBx3.pcm"
        available = pcm.exists()
        if downloaded_only and not available:
            continue
        start, end = bounds[session]
        speech = merge_intervals(speech_by_session[session], gap_seconds=0.1)
        pools = {
            "isolated_input_candidate": complement_intervals(start, end, speech),
            "speech_plus_input_candidate": speech,
        }
        for role, intervals in pools.items():
            for index, (left, right) in enumerate(intervals):
                duration = right - left
                if duration < min_seconds:
                    continue
                rows.append(
                    {
                        "source": SOURCE,
                        "session": session,
                        "group_id": f"{SOURCE}:session:{session}",
                        "split": session_split(session),
                        "candidate_role": role,
                        "candidate_id": f"{session}:{role}:{index:05d}",
                        "pcm_path": str(pcm),
                        "pcm_available": int(available),
                        "start_seconds": round(left, 6),
                        "end_seconds": round(right, 6),
                        "duration_seconds": round(duration, 6),
                        "sample_rate": SAMPLE_RATE,
                        "channels": CHANNELS,
                        "sample_format": SAMPLE_FORMAT,
                        "review_status": "needs_keyboard_mouse_event_filter",
                        "license": "MISP-DATASET-LICENSE-NONCOMMERCIAL-REVIEW",
                    }
                )
    return rows


def write_outputs(rows: list[dict[str, object]], manifest: pathlib.Path) -> None:
    manifest.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        raise SystemExit("No candidate intervals were found")
    with manifest.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)

    unique_seconds: dict[str, float] = defaultdict(float)
    sessions: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        role = str(row["candidate_role"])
        unique_seconds[role] += float(row["duration_seconds"])
        sessions[role].add(str(row["session"]))
    summary = {
        "manifest": str(manifest),
        "row_count": len(rows),
        "counting_note": (
            "Unique timeline hours are the valid corpus-duration measure. "
            "Channel-hours describe available microphone views and must not be "
            "reported as unique event duration."
        ),
        "roles": {
            role: {
                "sessions": len(sessions[role]),
                "unique_timeline_hours": seconds / 3600.0,
                "channel_hours": seconds * CHANNELS / 3600.0,
            }
            for role, seconds in sorted(unique_seconds.items())
        },
    }
    summary_path = manifest.with_suffix(".summary.json")
    summary_path.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--transcriptions",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting\transcription"),
    )
    parser.add_argument(
        "--pcm-root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting\selected-CSOBx3"),
    )
    parser.add_argument(
        "--manifest",
        type=pathlib.Path,
        default=pathlib.Path(
            r"D:\data\manifests\keyboard-mining\misp_event_candidates.csv"
        ),
    )
    parser.add_argument("--downloaded-only", action="store_true")
    parser.add_argument("--min-seconds", type=float, default=0.25)
    parser.add_argument(
        "--session-plan",
        type=pathlib.Path,
        help="Optional JSON plan containing selected_sessions or sessions entries",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    session_filter = None
    if args.session_plan:
        plan = json.loads(args.session_plan.read_text(encoding="utf-8"))
        if "selected_sessions" in plan:
            session_filter = set(plan["selected_sessions"])
        else:
            session_filter = {item["session"] for item in plan["sessions"]}
    rows = build_rows(
        args.transcriptions,
        args.pcm_root,
        downloaded_only=args.downloaded_only,
        min_seconds=args.min_seconds,
        session_filter=session_filter,
    )
    write_outputs(rows, args.manifest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
