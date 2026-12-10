from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable

import soundfile as sf


AUDIO_SUFFIXES = {".wav", ".flac", ".ogg"}
SPEECH_LABEL_MARKERS = {
    "speech",
    "voice",
    "singing",
    "whisper",
    "conversation",
    "narration",
    "child_speech",
    "male_speech",
    "female_speech",
    "laughter",
    "crying",
    "cough",
    "sneeze",
    "breathing",
    "snoring",
    "sipping",
    "throat_clearing",
}
KEYBOARD_LABEL_MARKERS = {"keyboard", "computer_keyboard", "keyboard_typing", "typing", "typewriter", "key_click"}
MOUSE_LABEL_MARKERS = {"mouse", "mouse_click", "computer_mouse"}


def normalized_label(value: str) -> str:
    return value.strip().lower().replace(" ", "_").replace("-", "_")


def category_for_labels(labels: Iterable[str]) -> str:
    normalized = {normalized_label(label) for label in labels}
    has_keyboard = bool(normalized & KEYBOARD_LABEL_MARKERS)
    has_mouse = bool(normalized & MOUSE_LABEL_MARKERS)
    if has_keyboard and has_mouse:
        return "keyboard_mouse"
    if has_keyboard:
        return "keyboard"
    if has_mouse:
        return "mouse"
    return "background"


def contains_protected_human_sound(labels: Iterable[str]) -> bool:
    normalized = {normalized_label(label) for label in labels}
    return any(any(marker in label for marker in SPEECH_LABEL_MARKERS) for label in normalized)


def audio_index(root: Path) -> dict[str, Path]:
    result: dict[str, Path] = {}
    for path in root.rglob("*"):
        if path.is_file() and path.suffix.lower() in AUDIO_SUFFIXES:
            result.setdefault(path.stem, path.resolve())
    return result


def audio_record(
    path: Path,
    *,
    role: str,
    category: str,
    split: str,
    source: str,
    license_name: str,
    group_id: str,
    tags: list[str],
) -> dict[str, Any]:
    info = sf.info(path)
    return {
        "path": str(path.resolve()),
        "role": role,
        "category": category,
        "split": split,
        "source": source,
        "license": license_name or "REVIEW_REQUIRED",
        "group_id": group_id,
        "sample_rate": info.samplerate,
        "channels": info.channels,
        "frames": info.frames,
        "duration": info.duration,
        "tags": tags,
    }


def write_jsonl(records: Iterable[dict[str, Any]], output: Path) -> None:
    records = list(records)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
    print(f"wrote {len(records)} records to {output}")


def find_one(root: Path, name: str) -> Path:
    matches = list(root.rglob(name))
    if not matches:
        raise FileNotFoundError(f"could not find {name} below {root}")
    return matches[0]


def build_esc50(root: Path) -> list[dict[str, Any]]:
    metadata_path = find_one(root, "esc50.csv")
    index = audio_index(root)
    records = []
    with metadata_path.open("r", encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    # A small number of Freesound sources appear in more than one official fold.
    # Keep each source entirely in the highest-numbered fold to prevent leakage.
    source_fold: dict[str, int] = {}
    for row in rows:
        source = row.get("src_file") or row["filename"]
        source_fold[source] = max(source_fold.get(source, 0), int(row["fold"]))
    for row in rows:
        if contains_protected_human_sound([row["category"]]):
            continue
        path = index.get(Path(row["filename"]).stem)
        if not path:
            raise FileNotFoundError(f"ESC-50 audio missing: {row['filename']}")
        source = row.get("src_file") or row["filename"]
        fold = source_fold[source]
        split = "train" if fold <= 3 else "validation" if fold == 4 else "test"
        category = category_for_labels([row["category"]])
        records.append(
            audio_record(
                path,
                role="noise",
                category=category,
                split=split,
                source="ESC-50",
                license_name="CC-BY-NC-3.0",
                group_id=f"esc50:{source}",
                tags=[row["category"], f"original-fold:{row['fold']}", f"assigned-fold:{fold}"],
            )
        )
    return records


def metadata_license(metadata: dict[str, Any], stem: str) -> str:
    item = metadata.get(stem) or metadata.get(str(stem)) or {}
    if not isinstance(item, dict):
        return "REVIEW_REQUIRED"
    for key in ("license", "licence", "license_name"):
        if item.get(key):
            return str(item[key])
    return "REVIEW_REQUIRED"


def read_json_if_present(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {}
    value = json.loads(path.read_text(encoding="utf-8"))
    return value if isinstance(value, dict) else {}


def build_fsd50k(root: Path, include_background: bool) -> list[dict[str, Any]]:
    index = audio_index(root)
    records: list[dict[str, Any]] = []
    for csv_name, metadata_name, fallback_split in (
        ("dev.csv", "dev_clips_info_FSD50K.json", "train"),
        ("eval.csv", "eval_clips_info_FSD50K.json", "test"),
    ):
        csv_path = find_one(root, csv_name)
        metadata_matches = list(root.rglob(metadata_name))
        metadata = read_json_if_present(metadata_matches[0] if metadata_matches else None)
        with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                stem = str(row["fname"])
                path = index.get(stem)
                if not path:
                    raise FileNotFoundError(f"FSD50K audio missing: {stem}.wav")
                labels = [label.strip() for label in row.get("labels", "").split(",") if label.strip()]
                if contains_protected_human_sound(labels):
                    continue
                category = category_for_labels(labels)
                if category == "background" and not include_background:
                    continue
                raw_split = row.get("split") or fallback_split
                split = "validation" if raw_split in {"val", "validation"} else raw_split
                records.append(
                    audio_record(
                        path,
                        role="noise",
                        category=category,
                        split=split,
                        source="FSD50K",
                        license_name=metadata_license(metadata, stem),
                        group_id=f"fsd50k:{stem}",
                        tags=labels + (["weak-label-review"] if category != "background" else []),
                    )
                )
    return records


def source_group(path: Path, root: Path, source: str) -> str:
    relative = path.relative_to(root).as_posix()
    parent = Path(relative).parent.as_posix()
    return f"{source}:{parent}:{path.stem}"


def load_dns_speaker_map(filelist_root: Path | None) -> dict[str, str]:
    if filelist_root is None:
        return {}
    speakers: dict[str, str] = {}
    ambiguous: set[str] = set()
    for metadata in filelist_root.rglob("*.csv"):
        with metadata.open("r", encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                filename = str(row.get("filename", "")).replace("\\", "/")
                speaker_id = str(row.get("speaker_id", "")).strip()
                if not filename or not speaker_id:
                    continue
                stem = Path(filename).stem
                previous = speakers.get(stem)
                if previous is not None and previous != speaker_id:
                    ambiguous.add(stem)
                else:
                    speakers[stem] = speaker_id
    for stem in ambiguous:
        speakers.pop(stem, None)
    return speakers


def dns_group_id(path: Path, root: Path, role: str, speaker_map: dict[str, str]) -> str:
    if role == "clean":
        speaker = speaker_map.get(path.stem)
        if speaker:
            return f"DNS-Challenge:speaker:{speaker}"
        for pattern, prefix in (
            (r"reader_(\d+)", "read-speech"),
            (r"^(\d{4})_", "cremad"),
            (r"^(p\d{3})_", "vctk"),
        ):
            match = re.search(pattern, path.stem, flags=re.IGNORECASE)
            if match:
                return f"DNS-Challenge:speaker:{prefix}:{match.group(1).lower()}"
    if role == "rir":
        relative_parent = path.relative_to(root).parent.as_posix()
        return f"DNS-Challenge:rir-room:{relative_parent}"
    return source_group(path, root, "DNS-Challenge")


def detect_dns_role(path: Path) -> str | None:
    components = [normalized_label(part) for part in path.parts]
    joined = "/".join(components)
    if "impulse_response" in joined or "room_impulse" in joined or "rir" in components:
        return "rir"
    if any("noise" in part for part in components):
        return "noise"
    if any(
        marker in joined
        for marker in (
            "clean",
            "read_speech",
            "emotional_speech",
            "vctk_wav48_silence_trimmed",
        )
    ):
        return "clean"
    return None


def split_from_group(group_id: str, validation_percent: int, test_percent: int) -> str:
    bucket = int.from_bytes(hashlib.sha1(group_id.encode("utf-8")).digest()[:4], "big") % 100
    if bucket < test_percent:
        return "test"
    if bucket < test_percent + validation_percent:
        return "validation"
    return "train"


def build_dns(
    roots: list[tuple[Path, str]],
    validation_percent: int,
    test_percent: int,
    speaker_filelists: Path | None = None,
) -> list[dict[str, Any]]:
    records = []
    skipped: list[tuple[Path, str]] = []
    speaker_map = load_dns_speaker_map(speaker_filelists)
    for root, configured_role in roots:
        for path in root.rglob("*"):
            if not path.is_file() or path.suffix.lower() not in AUDIO_SUFFIXES:
                continue
            role = detect_dns_role(path) if configured_role == "auto" else configured_role
            if role is None:
                continue
            category = "speech" if role == "clean" else "rir" if role == "rir" else "background"
            group_id = dns_group_id(path, root, role, speaker_map)
            try:
                records.append(
                    audio_record(
                        path.resolve(),
                        role=role,
                        category=category,
                        split=split_from_group(group_id, validation_percent, test_percent),
                        source="DNS-Challenge",
                        license_name="DNS-ORIGINAL-TERMS-REVIEW",
                        group_id=group_id,
                        tags=["license-review-required"],
                    )
                )
            except (OSError, RuntimeError, ValueError) as error:
                skipped.append((path, str(error)))
                if len(skipped) <= 100:
                    print(f"skipping unreadable audio: {path}: {error}", flush=True)
    if skipped:
        print(f"skipped {len(skipped)} unreadable DNS audio files", flush=True)
    return records


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def audit(records: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    path_seen: set[str] = set()
    group_splits: dict[str, set[str]] = defaultdict(set)
    duration = Counter()
    count = Counter()
    license_count = Counter()
    for record in records:
        required = {"path", "role", "category", "split", "source", "license", "group_id"}
        missing = sorted(required - record.keys())
        if missing:
            errors.append(f"missing {missing}: {record}")
            continue
        if record["path"] in path_seen:
            errors.append(f"duplicate path: {record['path']}")
        path_seen.add(record["path"])
        group_splits[str(record["group_id"])].add(str(record["split"]))
        key = (record["split"], record["role"], record["category"], record["source"])
        count[key] += 1
        duration[key] += float(record.get("duration", 0.0))
        license_count[str(record["license"])] += 1
    for group_id, splits in group_splits.items():
        if len(splits) > 1:
            errors.append(f"group split leakage: {group_id} -> {sorted(splits)}")
    print("split\trole\tcategory\tsource\tfiles\thours")
    for key in sorted(count):
        print("\t".join(map(str, key)), count[key], f"{duration[key] / 3600:.2f}", sep="\t")
    print("\nlicenses")
    for name, value in sorted(license_count.items()):
        print(f"{name}\t{value}")
    if errors:
        print("\nerrors")
        for error in errors:
            print(error)
    return errors


def main() -> None:
    parser = argparse.ArgumentParser(description="Build and audit manifests for TS3 denoiser corpora.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    esc = subparsers.add_parser("esc50")
    esc.add_argument("root", type=Path)
    esc.add_argument("--output", type=Path, required=True)

    fsd = subparsers.add_parser("fsd50k")
    fsd.add_argument("root", type=Path)
    fsd.add_argument("--output", type=Path, required=True)
    fsd.add_argument("--include-background", action="store_true")

    dns = subparsers.add_parser("dns")
    dns.add_argument("--clean", type=Path, action="append", default=[])
    dns.add_argument("--noise", type=Path, action="append", default=[])
    dns.add_argument("--rir", type=Path, action="append", default=[])
    dns.add_argument("--auto", type=Path, action="append", default=[])
    dns.add_argument("--validation-percent", type=int, default=10)
    dns.add_argument("--test-percent", type=int, default=5)
    dns.add_argument("--speaker-filelists", type=Path)
    dns.add_argument("--output", type=Path, required=True)

    merge = subparsers.add_parser("merge")
    merge.add_argument("inputs", type=Path, nargs="+")
    merge.add_argument("--output", type=Path, required=True)

    audit_parser = subparsers.add_parser("audit")
    audit_parser.add_argument("manifest", type=Path)

    args = parser.parse_args()
    if args.command == "esc50":
        write_jsonl(build_esc50(args.root), args.output)
    elif args.command == "fsd50k":
        write_jsonl(build_fsd50k(args.root, args.include_background), args.output)
    elif args.command == "dns":
        roots = [(path, role) for role in ("clean", "noise", "rir", "auto") for path in getattr(args, role)]
        if not roots:
            parser.error("dns requires at least one --clean, --noise, or --rir directory")
        write_jsonl(
            build_dns(
                roots,
                args.validation_percent,
                args.test_percent,
                speaker_filelists=args.speaker_filelists,
            ),
            args.output,
        )
    elif args.command == "merge":
        records = [record for path in args.inputs for record in read_jsonl(path)]
        if audit(records):
            raise SystemExit("refusing to write a manifest with audit errors")
        write_jsonl(records, args.output)
    else:
        if audit(read_jsonl(args.manifest)):
            raise SystemExit(1)


if __name__ == "__main__":
    main()
