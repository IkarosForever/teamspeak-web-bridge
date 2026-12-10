from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

from audio_data import load_mono


def safe_name(value: str) -> str:
    return "".join(character if character.isalnum() or character in "-_" else "_" for character in value)


def main() -> None:
    parser = argparse.ArgumentParser(description="Materialize a manifest as 48 kHz mono WAV for fast repeated training.")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output-root", type=Path, required=True)
    parser.add_argument("--output-manifest", type=Path, required=True)
    parser.add_argument("--sample-rate", type=int, default=48000)
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()
    with args.manifest.open("r", encoding="utf-8") as handle:
        records = [json.loads(line) for line in handle if line.strip()]

    def convert(record: dict) -> dict:
        digest = hashlib.sha1(record["path"].encode("utf-8")).hexdigest()[:16]
        destination = (
            args.output_root
            / safe_name(record["source"])
            / safe_name(record["split"])
            / safe_name(record["category"])
            / f"{digest}.wav"
        )
        if not destination.exists():
            destination.parent.mkdir(parents=True, exist_ok=True)
            audio = load_mono(record["path"], args.sample_rate)
            peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
            if peak > 1.0:
                audio = audio / peak
            temporary = destination.with_suffix(".wav.part")
            sf.write(temporary, audio, args.sample_rate, format="WAV", subtype="PCM_16")
            temporary.replace(destination)
        info = sf.info(destination)
        result = dict(record)
        result["original_path"] = record["path"]
        result["path"] = str(destination.resolve())
        result["sample_rate"] = info.samplerate
        result["channels"] = info.channels
        result["frames"] = info.frames
        result["duration"] = info.duration
        return result

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        converted = list(executor.map(convert, records))
    args.output_manifest.parent.mkdir(parents=True, exist_ok=True)
    with args.output_manifest.open("w", encoding="utf-8") as handle:
        for record in converted:
            handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
    hours = sum(float(record["duration"]) for record in converted) / 3600
    print(f"materialized {len(converted)} files ({hours:.2f} hours) to {args.output_root}")


if __name__ == "__main__":
    main()
