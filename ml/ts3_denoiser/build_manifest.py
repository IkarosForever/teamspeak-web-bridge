from __future__ import annotations

import argparse
import hashlib
import json
import random
from pathlib import Path

import soundfile as sf


AUDIO_SUFFIXES = {".wav", ".flac", ".ogg", ".mp3", ".m4a"}


def classify(path: Path) -> tuple[str, str]:
    text = " ".join(part.lower() for part in path.parts)
    if "rir" in text or "impulse" in text:
        return "rir", "rir"
    if "keyboard_mouse" in text or "keyboard-mouse" in text or "combined" in text:
        return "noise", "keyboard_mouse"
    if "keyboard" in text or "typing" in text or "key_click" in text:
        return "noise", "keyboard"
    if "mouse" in text or "mouse_click" in text:
        return "noise", "mouse"
    if "fan" in text:
        return "noise", "computer_fan"
    if "handling" in text or "clothing" in text or "desk" in text:
        return "noise", "handling"
    if "noise" in text or "background" in text or "demand" in text or "fsd50" in text:
        return "noise", "background"
    return "clean", "speech"


def stable_split(group_id: str, validation_percent: int, test_percent: int) -> str:
    digest = hashlib.sha1(group_id.encode("utf-8")).digest()
    bucket = int.from_bytes(digest[:2], "big") % 100
    if bucket < test_percent:
        return "test"
    return "validation" if bucket < test_percent + validation_percent else "train"


def main() -> None:
    parser = argparse.ArgumentParser(description="Build a licensed audio JSONL manifest.")
    parser.add_argument("roots", nargs="+", type=Path)
    parser.add_argument("--output", type=Path, default=Path("data/manifest.jsonl"))
    parser.add_argument("--license", default="REVIEW_REQUIRED")
    parser.add_argument("--source", default="local")
    parser.add_argument("--validation-percent", type=int, default=10)
    parser.add_argument("--test-percent", type=int, default=5)
    parser.add_argument("--seed", type=int, default=20260711)
    args = parser.parse_args()

    records = []
    for root in args.roots:
        for path in root.rglob("*"):
            if not path.is_file() or path.suffix.lower() not in AUDIO_SUFFIXES:
                continue
            try:
                info = sf.info(path)
            except Exception as exc:
                print(f"skip {path}: {exc}")
                continue
            role, category = classify(path)
            group_id = f"{args.source}:{root.name}:{path.relative_to(root).as_posix()}"
            records.append(
                {
                    "path": str(path.resolve()),
                    "role": role,
                    "category": category,
                    "split": stable_split(group_id, args.validation_percent, args.test_percent),
                    "source": args.source,
                    "license": args.license,
                    "group_id": group_id,
                    "sample_rate": info.samplerate,
                    "channels": info.channels,
                    "frames": info.frames,
                    "duration": info.duration,
                    "tags": [],
                }
            )

    random.Random(args.seed).shuffle(records)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    print(f"wrote {len(records)} records to {args.output}")


if __name__ == "__main__":
    main()
