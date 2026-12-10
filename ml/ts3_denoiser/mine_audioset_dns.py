from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

import soundfile as sf


CORE_INPUT_LABELS = {
    "typing",
    "computer keyboard",
    "typewriter",
    "mouse click",
}

# These labels contain useful impulsive desktop sounds, but also include false
# positives such as machinery and train wheels. Keep them in a review queue.
RELATED_INPUT_LABELS = {
    "clicking",
    "clickety-clack",
    "tap",
}

SPEECH_MARKERS = (
    "speech",
    "conversation",
    "narration",
    "monologue",
    "whispering",
)

AUDIO_SUFFIXES = {".wav", ".flac", ".ogg"}


def normalize(value: str) -> str:
    return " ".join(value.strip().lower().replace("_", " ").split())


def find_file(root: Path, name: str) -> Path:
    matches = list(root.rglob(name))
    if not matches:
        raise FileNotFoundError(f"could not find {name} below {root}")
    return matches[0]


def load_class_names(path: Path) -> dict[str, str]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return {row["mid"]: row["display_name"] for row in csv.DictReader(handle)}


def annotation_rows(paths: Iterable[Path]) -> Iterable[dict[str, Any]]:
    for path in paths:
        with path.open("r", encoding="utf-8", newline="") as handle:
            rows = (line for line in handle if not line.startswith("#"))
            reader = csv.reader(rows, skipinitialspace=True)
            for row in reader:
                if len(row) < 4:
                    continue
                yield {
                    "youtube_id": row[0].strip(),
                    "start_seconds": float(row[1]),
                    "end_seconds": float(row[2]),
                    "label_ids": [item.strip() for item in row[3].strip('"').split(",") if item.strip()],
                    "partition": path.stem,
                }


def audio_index(root: Path) -> dict[str, Path]:
    result: dict[str, Path] = {}
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in AUDIO_SUFFIXES:
            result.setdefault(path.stem, path.resolve())
    return result


def has_speech(labels: Iterable[str]) -> bool:
    normalized = [normalize(label) for label in labels]
    return any(marker in label for label in normalized for marker in SPEECH_MARKERS)


def input_tier(labels: Iterable[str]) -> str | None:
    normalized = {normalize(label) for label in labels}
    if normalized & CORE_INPUT_LABELS:
        return "core"
    if normalized & RELATED_INPUT_LABELS:
        return "related-review"
    return None


def category(labels: Iterable[str]) -> str:
    normalized = {normalize(label) for label in labels}
    has_keyboard = bool(normalized & {"typing", "computer keyboard", "typewriter", "clickety-clack"})
    has_mouse = bool(normalized & {"mouse click"})
    if has_keyboard and has_mouse:
        return "keyboard_mouse"
    if has_mouse:
        return "mouse"
    return "keyboard"


def record_for(path: Path, row: dict[str, Any], labels: list[str], tier: str) -> dict[str, Any]:
    info = sf.info(path)
    return {
        "path": str(path),
        "role": "noise",
        "category": category(labels),
        "split": "review",
        "source": "DNS-Challenge/AudioSet",
        "license": "AUDIOSET-YOUTUBE-SOURCE-TERMS-REVIEW",
        "group_id": f"audioset:{row['youtube_id']}",
        "sample_rate": info.samplerate,
        "channels": info.channels,
        "frames": info.frames,
        "duration": info.duration,
        "tags": labels,
        "audioset_partition": row["partition"],
        "audioset_start_seconds": row["start_seconds"],
        "audioset_end_seconds": row["end_seconds"],
        "match_tier": tier,
        "contains_speech_label": has_speech(labels),
    }


def write_jsonl(path: Path, records: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")


def hours(records: Iterable[dict[str, Any]]) -> float:
    return sum(float(record["duration"]) for record in records) / 3600.0


def main() -> None:
    parser = argparse.ArgumentParser(description="Map AudioSet labels onto locally extracted DNS noise audio.")
    parser.add_argument("--metadata-root", type=Path, required=True)
    parser.add_argument("--dns-noise-root", type=Path, required=True)
    parser.add_argument("--output-root", type=Path, required=True)
    args = parser.parse_args()

    class_names = load_class_names(find_file(args.metadata_root, "class_labels_indices.csv"))
    segment_paths = [
        find_file(args.metadata_root, name)
        for name in ("balanced_train_segments.csv", "eval_segments.csv", "unbalanced_train_segments.csv")
    ]
    index = audio_index(args.dns_noise_root)

    records_by_id: dict[str, dict[str, Any]] = {}
    label_counts: Counter[str] = Counter()
    for row in annotation_rows(segment_paths):
        audio_path = index.get(row["youtube_id"])
        if audio_path is None:
            continue
        labels = [class_names.get(label_id, label_id) for label_id in row["label_ids"]]
        tier = input_tier(labels)
        if tier is None:
            continue
        for label in labels:
            label_counts[label] += 1
        candidate = record_for(audio_path, row, labels, tier)
        previous = records_by_id.get(row["youtube_id"])
        if previous is None or (previous["match_tier"] != "core" and tier == "core"):
            records_by_id[row["youtube_id"]] = candidate

    all_records = sorted(records_by_id.values(), key=lambda item: item["path"])
    core_isolated = [record for record in all_records if record["match_tier"] == "core" and not record["contains_speech_label"]]
    related_review = [record for record in all_records if record["match_tier"] == "related-review" and not record["contains_speech_label"]]
    speech_input = [record for record in all_records if record["contains_speech_label"]]

    args.output_root.mkdir(parents=True, exist_ok=True)
    write_jsonl(args.output_root / "audioset_dns_keyboard_core.jsonl", core_isolated)
    write_jsonl(args.output_root / "audioset_dns_keyboard_related_review.jsonl", related_review)
    write_jsonl(args.output_root / "audioset_dns_speech_keyboard.jsonl", speech_input)

    summary = {
        "dns_audio_files_indexed": len(index),
        "core_isolated": {"clips": len(core_isolated), "hours": hours(core_isolated)},
        "related_review": {"clips": len(related_review), "hours": hours(related_review)},
        "speech_input": {"clips": len(speech_input), "hours": hours(speech_input)},
        "matched_label_counts": dict(label_counts.most_common()),
        "notes": [
            "Core and related records are weak AudioSet labels and require acoustic review.",
            "Related-review includes ambiguous labels such as machinery clickety-clack.",
            "AudioSet source audio remains subject to original YouTube source terms.",
        ],
    }
    summary_path = args.output_root / "audioset_dns_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
