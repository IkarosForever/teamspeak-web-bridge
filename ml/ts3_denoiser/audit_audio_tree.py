"""Measure audio duration in an extracted corpus without modifying files."""

from __future__ import annotations

import argparse
import json
import pathlib
from collections import defaultdict


def duration_seconds(path: pathlib.Path) -> float | None:
    try:
        import soundfile as sf

        info = sf.info(str(path))
        return float(info.frames) / float(info.samplerate)
    except Exception:
        pass
    try:
        from mutagen import File

        info = File(path)
        if info is not None and getattr(info, "info", None) is not None:
            return float(info.info.length)
    except Exception:
        pass
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=pathlib.Path)
    parser.add_argument("--output", type=pathlib.Path)
    args = parser.parse_args()

    extensions = {".wav", ".flac", ".ogg", ".mp3", ".m4a", ".opus"}
    totals: dict[str, float] = defaultdict(float)
    counts: dict[str, int] = defaultdict(int)
    unreadable: list[str] = []
    for path in args.root.rglob("*"):
        extension = path.suffix.lower()
        if not path.is_file() or extension not in extensions:
            continue
        seconds = duration_seconds(path)
        if seconds is None:
            unreadable.append(str(path))
            continue
        totals[extension] += seconds
        counts[extension] += 1

    report = {
        "root": str(args.root),
        "file_count": sum(counts.values()),
        "total_hours": sum(totals.values()) / 3600.0,
        "by_extension": {
            extension: {"files": counts[extension], "hours": seconds / 3600.0}
            for extension, seconds in sorted(totals.items())
        },
        "unreadable_count": len(unreadable),
        "unreadable_examples": unreadable[:25],
    }
    payload = json.dumps(report, ensure_ascii=False, indent=2)
    print(payload)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
