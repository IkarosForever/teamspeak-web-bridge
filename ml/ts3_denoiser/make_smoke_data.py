from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import soundfile as sf


def write_record(handle, path: Path, role: str, category: str, split: str) -> None:
    info = sf.info(path)
    record = {
        "path": str(path.resolve()),
        "role": role,
        "category": category,
        "split": split,
        "source": "synthetic-smoke-test-only",
        "license": "generated",
        "group_id": f"smoke:{path.stem}",
        "sample_rate": info.samplerate,
        "channels": info.channels,
        "frames": info.frames,
        "duration": info.duration,
        "tags": ["smoke-test-only"],
    }
    handle.write(json.dumps(record) + "\n")


def main() -> None:
    root = Path("data/smoke")
    root.mkdir(parents=True, exist_ok=True)
    sample_rate = 48000
    seconds = 5
    samples = sample_rate * seconds
    time = np.arange(samples, dtype=np.float32) / sample_rate
    rng = np.random.default_rng(20260711)

    clean = (0.08 * np.sin(2 * np.pi * 140 * time) + 0.03 * np.sin(2 * np.pi * 310 * time)).astype(np.float32)
    clean *= (0.35 + 0.65 * np.square(np.sin(2 * np.pi * 2.7 * time))).astype(np.float32)
    keyboard = np.zeros(samples, dtype=np.float32)
    for position in range(2000, samples, 5700):
        length = min(420, samples - position)
        envelope = np.exp(-np.arange(length) / 75.0)
        keyboard[position : position + length] += (rng.normal(0, 0.35, length) * envelope).astype(np.float32)
    background = rng.normal(0, 0.015, samples).astype(np.float32)
    rir = np.zeros(6000, dtype=np.float32)
    rir[0] = 1.0
    rir[1300] = 0.18
    rir[3100] = 0.08

    files = {
        "clean_train.wav": clean,
        "clean_validation.wav": np.roll(clean, 300),
        "keyboard_train.wav": keyboard,
        "keyboard_validation.wav": np.roll(keyboard, 700),
        "background_train.wav": background,
        "background_validation.wav": np.roll(background, 1300),
        "rir_train.wav": rir,
        "rir_validation.wav": np.roll(rir, 30),
    }
    for name, audio in files.items():
        sf.write(root / name, audio, sample_rate, subtype="FLOAT")

    manifest = Path("data/manifest.jsonl")
    manifest.parent.mkdir(parents=True, exist_ok=True)
    with manifest.open("w", encoding="utf-8") as handle:
        for split in ("train", "validation"):
            write_record(handle, root / f"clean_{split}.wav", "clean", "speech", split)
            write_record(handle, root / f"keyboard_{split}.wav", "noise", "keyboard", split)
            write_record(handle, root / f"background_{split}.wav", "noise", "background", split)
            write_record(handle, root / f"rir_{split}.wav", "rir", "rir", split)
    print(f"created smoke-test data and {manifest}")


if __name__ == "__main__":
    main()
