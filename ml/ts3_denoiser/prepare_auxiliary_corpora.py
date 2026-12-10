"""Prepare SKAID, MS-SNSD Typing, and MISC manifests for v2 training."""

from __future__ import annotations

import hashlib
import json
import math
import pathlib
import subprocess

import imageio_ffmpeg
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly


DATA = pathlib.Path(r"D:\data")
MANIFESTS = DATA / "manifests"
PROCESSED = DATA / "processed"
TARGET_RATE = 48000


def stable_split(group: str, validation: int = 10, test: int = 10) -> str:
    bucket = int(hashlib.sha256(group.encode("utf-8")).hexdigest()[:8], 16) % 100
    if bucket < test:
        return "test"
    if bucket < test + validation:
        return "validation"
    return "train"


def audio_record(
    path: pathlib.Path,
    role: str,
    category: str,
    split: str,
    source: str,
    license_name: str,
    group: str,
) -> dict:
    info = sf.info(path)
    return {
        "path": str(path.resolve()),
        "role": role,
        "category": category,
        "split": split,
        "source": source,
        "license": license_name,
        "group_id": group,
        "sample_rate": info.samplerate,
        "channels": info.channels,
        "frames": info.frames,
        "duration": info.duration,
        "tags": [],
    }


def prepare_skaid() -> list[dict]:
    source_root = (
        DATA
        / "public"
        / "SKAID"
        / "Participant Recordings_zip"
        / "Participant Recordings"
    )
    output_root = PROCESSED / "skaid-48k"
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    records: list[dict] = []
    for source in sorted(source_root.glob("*/*.m4a")):
        participant = source.parent.name
        destination = output_root / participant / f"{source.stem}.wav"
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    str(source),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    str(TARGET_RATE),
                    "-c:a",
                    "pcm_s16le",
                    str(destination),
                ],
                check=True,
            )
        group = f"SKAID:participant:{participant}"
        records.append(
            audio_record(
                destination,
                "noise",
                "keyboard",
                stable_split(group),
                "SKAID",
                "SKAID-ACADEMIC-RESEARCH-LICENSE-REVIEW",
                group,
            )
        )
    return records


def prepare_ms_snsd() -> list[dict]:
    source_root = DATA / "public" / "MS-SNSD"
    output_root = PROCESSED / "ms-snsd-typing-48k"
    records: list[dict] = []
    sources = sorted(source_root.glob("noise_train/Typing_*.wav")) + sorted(
        source_root.glob("noise_test/Typing_*.wav")
    )
    for source in sources:
        partition = source.parent.name
        destination = output_root / partition / source.name
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            audio, rate = sf.read(source, dtype="float32", always_2d=True)
            audio = np.mean(audio, axis=1, dtype=np.float32)
            divisor = math.gcd(rate, TARGET_RATE)
            audio = resample_poly(
                audio, TARGET_RATE // divisor, rate // divisor
            ).astype(np.float32)
            sf.write(destination, audio, TARGET_RATE, subtype="PCM_16")
        if partition == "noise_train":
            split = "train"
        else:
            split = "validation" if source.stem.endswith("_1") else "test"
        group = f"MS-SNSD:{partition}:{source.stem}"
        records.append(
            audio_record(
                destination,
                "noise",
                "keyboard",
                split,
                "MS-SNSD",
                "MIT",
                group,
            )
        )
    return records


def prepare_misc() -> list[dict]:
    source_root = (
        DATA
        / "public"
        / "MISC"
        / "extracted"
        / "MISC_Public_Release"
        / "Audio"
    )
    records: list[dict] = []
    for source in sorted(source_root.glob("*/*.wav")):
        pair = source.parent.name
        group = f"MISC:pair:{pair}"
        records.append(
            audio_record(
                source,
                "clean",
                "speech",
                stable_split(group),
                "Microsoft-MISC",
                "MISC-DATASET-LICENSE-REVIEW",
                group,
            )
        )
    return records


def write_manifest(name: str, records: list[dict]) -> pathlib.Path:
    MANIFESTS.mkdir(parents=True, exist_ok=True)
    output = MANIFESTS / name
    with output.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return output


def summarize(records: list[dict]) -> dict:
    summary: dict[str, dict[str, float | int]] = {}
    for split in ("train", "validation", "test"):
        selected = [record for record in records if record["split"] == split]
        summary[split] = {
            "files": len(selected),
            "hours": sum(float(record["duration"]) for record in selected) / 3600,
        }
    return summary


def main() -> int:
    corpora = {
        "skaid-48k.jsonl": prepare_skaid(),
        "ms-snsd-typing-48k.jsonl": prepare_ms_snsd(),
        "misc-clean-48k.jsonl": prepare_misc(),
    }
    report = {}
    for name, records in corpora.items():
        output = write_manifest(name, records)
        report[name] = {"path": str(output), **summarize(records)}
    report_path = MANIFESTS / "auxiliary-corpora.summary.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
