"""Download the selected MISP-Meeting audio bundle with verification.

The training archives are large, so only the sessions already selected in the
MISP plan are extracted through HTTP range requests. The complete development
audio and transcription archives are downloaded as a held-out validation set.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import shutil
import sys
import time
import zipfile
from dataclasses import dataclass
from typing import Iterable

import requests
from remotezip import RemoteZip


TRAIN_F8N_URL = "https://ai-contest-static.xfyun.cn/misp/training-F8N.zip"


@dataclass(frozen=True)
class DownloadFile:
    name: str
    url: str
    md5: str
    extract: bool = False


COMPANION_FILES = (
    DownloadFile(
        "dev-CSOBx3.zip",
        "https://bjcdn.openstorage.cn/aicontest/misp/dev-CSOBx3.zip",
        "c7f51ae471fffec39aefa22ff4fe4e33",
        True,
    ),
    DownloadFile(
        "dev-F8N.zip",
        "https://bjcdn.openstorage.cn/aicontest/misp/dev-F8N.zip",
        "05fb159399f723e3803731c1478d70dc",
        True,
    ),
    DownloadFile(
        "dev-Transcription.zip",
        "https://bjcdn.openstorage.cn/aicontest/misp/dev-Transcription.zip",
        "9f6e50958c8b3b59f469dca066e13b69",
        True,
    ),
    DownloadFile(
        "meeting_summary.json",
        "https://bjcdn.openstorage.cn/aicontest/misp/meeting_summary.json",
        "917b37316a36cd61bc02b9468ab28fc6",
        False,
    ),
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--plan",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\manifests\keyboard-mining\misp_meeting_plan.json"),
    )
    parser.add_argument(
        "--root",
        type=pathlib.Path,
        default=pathlib.Path(r"D:\data\public\MISP-Meeting"),
    )
    parser.add_argument("--skip-csobx3", action="store_true")
    parser.add_argument("--skip-f8n", action="store_true")
    parser.add_argument("--skip-dev", action="store_true")
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--status-path", type=pathlib.Path)
    return parser.parse_args()


def load_plan(path: pathlib.Path) -> dict:
    plan = json.loads(path.read_text(encoding="utf-8"))
    if not plan.get("sessions"):
        raise ValueError(f"MISP plan has no sessions: {path}")
    return plan


def md5_file(path: pathlib.Path) -> str:
    digest = hashlib.md5()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(4 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_http(item: DownloadFile, destination: pathlib.Path) -> pathlib.Path:
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / item.name
    if target.exists() and md5_file(target) == item.md5:
        print(f"[companion] already verified: {target}", flush=True)
        return target

    partial = target.with_suffix(target.suffix + ".partial")
    offset = partial.stat().st_size if partial.exists() else 0
    headers = {"Range": f"bytes={offset}-"} if offset else {}
    with requests.get(item.url, headers=headers, stream=True, timeout=(30, 120)) as response:
        if offset and response.status_code != 206:
            partial.unlink(missing_ok=True)
            offset = 0
            response.close()
            return download_http(item, destination)
        response.raise_for_status()
        mode = "ab" if offset else "wb"
        total = int(response.headers.get("Content-Length", "0")) + offset
        written = offset
        last_report = time.monotonic()
        print(
            f"[companion] downloading {item.name}: "
            f"resume={offset / 2**30:.2f} GiB total={total / 2**30:.2f} GiB",
            flush=True,
        )
        with partial.open(mode) as output:
            for chunk in response.iter_content(chunk_size=4 * 1024 * 1024):
                if not chunk:
                    continue
                output.write(chunk)
                written += len(chunk)
                if time.monotonic() - last_report >= 30:
                    print(
                        f"[companion] {item.name}: {written / 2**30:.2f}/"
                        f"{total / 2**30:.2f} GiB",
                        flush=True,
                    )
                    last_report = time.monotonic()

    actual_md5 = md5_file(partial)
    if actual_md5 != item.md5:
        raise IOError(f"MD5 mismatch for {item.name}: {actual_md5} != {item.md5}")
    os.replace(partial, target)
    print(f"[companion] verified: {target}", flush=True)
    return target


def extract_zip_once(archive: pathlib.Path, destination: pathlib.Path) -> None:
    marker = destination / f".{archive.stem}.extract-complete"
    if marker.exists():
        print(f"[extract] already complete: {archive.name}", flush=True)
        return
    destination.mkdir(parents=True, exist_ok=True)
    print(f"[extract] extracting {archive} -> {destination}", flush=True)
    with zipfile.ZipFile(archive) as source:
        source.extractall(destination)
    marker.write_text(archive.name + "\n", encoding="ascii")


def f8n_members(session_ids: set[str]) -> list[tuple[str, str, int, int]]:
    selected: list[tuple[str, str, int, int]] = []
    with RemoteZip(TRAIN_F8N_URL) as archive:
        for info in archive.infolist():
            if info.is_dir() or not info.filename.lower().endswith((".wav", ".pcm")):
                continue
            parts = pathlib.PurePosixPath(info.filename).parts
            if len(parts) < 2 or parts[1] not in session_ids:
                continue
            selected.append((parts[1], info.filename, info.file_size, info.compress_size))
    selected.sort(key=lambda item: (item[0], item[1]))
    return selected


def write_paired_plan(
    source_plan: dict,
    members: Iterable[tuple[str, str, int, int]],
    path: pathlib.Path,
) -> dict:
    entries = [
        {
            "session": session,
            "archive_member": member,
            "file_bytes": file_size,
            "compressed_bytes": compressed_size,
        }
        for session, member, file_size, compressed_size in members
    ]
    payload = {
        "source": "MISP-Meeting paired training audio",
        "selected_session_count": source_plan["selected_session_count"],
        "selected_sessions": [item["session"] for item in source_plan["sessions"]],
        "csobx3": {
            "source_url": source_plan["source_url"],
            "compressed_bytes": source_plan["download_compressed_bytes"],
            "files": source_plan["sessions"],
        },
        "f8n": {
            "source_url": TRAIN_F8N_URL,
            "compressed_bytes": sum(item["compressed_bytes"] for item in entries),
            "file_bytes": sum(item["file_bytes"] for item in entries),
            "files": entries,
        },
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return payload


def download_csobx3(plan: dict, destination: pathlib.Path) -> None:
    from prepare_misp_meeting import SessionStats, download_sessions

    selected = [SessionStats(**item) for item in plan["sessions"]]
    download_sessions(selected, destination)


def download_f8n(
    members: list[tuple[str, str, int, int]], destination: pathlib.Path
) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with RemoteZip(TRAIN_F8N_URL) as archive:
        for index, (session, member, file_size, compressed_size) in enumerate(members, 1):
            session_dir = destination / session
            session_dir.mkdir(parents=True, exist_ok=True)
            target = session_dir / pathlib.PurePosixPath(member).name
            partial = target.with_suffix(target.suffix + ".partial")
            if target.exists() and target.stat().st_size == file_size:
                print(f"[F8N {index}/{len(members)}] already complete: {target}", flush=True)
                continue
            print(
                f"[F8N {index}/{len(members)}] {session}/{target.name}: "
                f"{compressed_size / 2**20:.1f} MiB compressed",
                flush=True,
            )
            try:
                with archive.open(member) as source, partial.open("wb") as output:
                    shutil.copyfileobj(source, output, length=4 * 1024 * 1024)
                if partial.stat().st_size != file_size:
                    raise IOError(
                        f"size mismatch for {member}: {partial.stat().st_size} != {file_size}"
                    )
                os.replace(partial, target)
            except Exception:
                partial.unlink(missing_ok=True)
                raise


def write_status(path: pathlib.Path, state: str, **extra: object) -> None:
    payload = {
        "state": state,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        **extra,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> int:
    args = parse_args()
    status_path = args.status_path or args.root / "misp_bundle_status.json"
    paired_plan_path = args.plan.with_name("misp_paired_training_plan.json")
    try:
        source_plan = load_plan(args.plan)
        session_ids = {item["session"] for item in source_plan["sessions"]}
        members = f8n_members(session_ids)
        found_sessions = {item[0] for item in members}
        missing_sessions = sorted(session_ids - found_sessions)
        if missing_sessions:
            raise RuntimeError(f"F8N sessions missing from archive: {', '.join(missing_sessions)}")
        paired_plan = write_paired_plan(source_plan, members, paired_plan_path)
        summary = {
            "sessions": len(session_ids),
            "csobx3_compressed_gib": round(
                paired_plan["csobx3"]["compressed_bytes"] / 2**30, 3
            ),
            "f8n_files": len(members),
            "f8n_compressed_gib": round(paired_plan["f8n"]["compressed_bytes"] / 2**30, 3),
            "f8n_raw_gib": round(paired_plan["f8n"]["file_bytes"] / 2**30, 3),
            "paired_plan": str(paired_plan_path),
        }
        print(json.dumps(summary, ensure_ascii=False), flush=True)
        write_status(status_path, "planned", **summary)
        if args.plan_only:
            return 0

        write_status(status_path, "downloading", phase="training-CSOBx3", **summary)
        if not args.skip_csobx3:
            download_csobx3(source_plan, args.root / "selected-CSOBx3")

        write_status(status_path, "downloading", phase="training-F8N", **summary)
        if not args.skip_f8n:
            download_f8n(members, args.root / "selected-F8N")

        if not args.skip_dev:
            archive_dir = args.root / "dev" / "archives"
            for item in COMPANION_FILES:
                write_status(status_path, "downloading", phase=item.name, **summary)
                target = download_http(item, archive_dir if item.extract else args.root)
                if item.extract:
                    extract_zip_once(target, args.root / "dev")

        write_status(status_path, "complete", **summary)
        print("MISP bundle download and verification complete.", flush=True)
        return 0
    except Exception as exc:
        write_status(status_path, "failed", error=repr(exc))
        print(f"MISP bundle failed: {exc!r}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
