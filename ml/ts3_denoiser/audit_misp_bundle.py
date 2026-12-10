"""Verify the selected MISP far/near-field bundle and transcription pairing."""

from __future__ import annotations

import argparse
import json
import pathlib
import wave
from collections import Counter, defaultdict


CSOBX3_RATE = 16000
CSOBX3_CHANNELS = 8
SAMPLE_WIDTH = 4


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting"),
    )
    parser.add_argument(
        "--plan",
        type=pathlib.Path,
        default=pathlib.Path(
            r"D:\data\manifests\keyboard-mining\misp_paired_training_plan.json"
        ),
    )
    parser.add_argument(
        "--output",
        type=pathlib.Path,
        default=pathlib.Path(
            r"D:\data\manifests\keyboard-mining\misp_bundle_audit.json"
        ),
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    plan = json.loads(args.plan.read_text(encoding="utf-8"))
    expected_sessions = set(plan["selected_sessions"])
    errors: list[str] = []
    session_duration: dict[str, float] = {}

    for item in plan["csobx3"]["files"]:
        session = item["session"]
        path = args.root / "selected-CSOBx3" / session / f"{session}-CSOBx3.pcm"
        if not path.exists():
            errors.append(f"missing CSOBx3: {path}")
            continue
        actual = path.stat().st_size
        expected = int(item["archive_file_bytes"])
        if actual != expected:
            errors.append(f"CSOBx3 size mismatch: {path}: {actual} != {expected}")
        session_duration[session] = actual / (
            CSOBX3_RATE * CSOBX3_CHANNELS * SAMPLE_WIDTH
        )

    f8n_counts: Counter[str] = Counter()
    f8n_rates: Counter[int] = Counter()
    f8n_channels: Counter[int] = Counter()
    f8n_widths: Counter[int] = Counter()
    f8n_duration_by_session: dict[str, list[float]] = defaultdict(list)
    for item in plan["f8n"]["files"]:
        session = item["session"]
        name = pathlib.PurePosixPath(item["archive_member"]).name
        path = args.root / "selected-F8N" / session / name
        if not path.exists():
            errors.append(f"missing F8N: {path}")
            continue
        actual = path.stat().st_size
        expected = int(item["file_bytes"])
        if actual != expected:
            errors.append(f"F8N size mismatch: {path}: {actual} != {expected}")
        with wave.open(str(path), "rb") as audio:
            f8n_counts[session] += 1
            f8n_rates[audio.getframerate()] += 1
            f8n_channels[audio.getnchannels()] += 1
            f8n_widths[audio.getsampwidth()] += 1
            f8n_duration_by_session[session].append(
                audio.getnframes() / audio.getframerate()
            )

    transcription_counts: Counter[str] = Counter()
    modality_offsets: list[float] = []
    for path in (args.root / "transcription").rglob("*.json"):
        relative = path.relative_to(args.root / "transcription")
        if relative.parts and relative.parts[0] in expected_sessions:
            transcription_counts[relative.parts[0]] += 1
            records = json.loads(path.read_text(encoding="utf-8"))
            for record in records.values():
                far = record.get("CSOBx3", {}).get("duration")
                near = record.get("F8N", {}).get("duration")
                if far and near and len(far) == 2 and len(near) == 2:
                    modality_offsets.append(float(far[0]) - float(near[0]))
                    break

    for session in sorted(expected_sessions):
        if f8n_counts[session] != transcription_counts[session]:
            errors.append(
                f"F8N/transcription count mismatch for {session}: "
                f"{f8n_counts[session]} != {transcription_counts[session]}"
            )

    dev_archives = sorted(
        path.name for path in (args.root / "dev" / "archives").glob("*") if path.is_file()
    )
    report = {
        "status": "ok" if not errors else "failed",
        "selected_sessions": len(expected_sessions),
        "unique_far_field_hours": sum(session_duration.values()) / 3600,
        "csobx3": {
            "files": len(session_duration),
            "sample_rate": CSOBX3_RATE,
            "channels": CSOBX3_CHANNELS,
            "sample_format": (
                "signed 32-bit little-endian PCM "
                "(24-bit capture precision, left-aligned)"
            ),
        },
        "f8n": {
            "files": sum(f8n_counts.values()),
            "speaker_channel_hours": sum(
                sum(values) for values in f8n_duration_by_session.values()
            )
            / 3600,
            "sample_rates": dict(f8n_rates),
            "channels": dict(f8n_channels),
            "sample_width_bytes": dict(f8n_widths),
        },
        "transcription_files": sum(transcription_counts.values()),
        "alignment": {
            "method": "per-record CSOBx3.duration and F8N.duration timestamps",
            "observed_start_offset_seconds": {
                "minimum": min(modality_offsets) if modality_offsets else None,
                "maximum": max(modality_offsets) if modality_offsets else None,
            },
        },
        "dev_archives": dev_archives,
        "errors": errors,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
