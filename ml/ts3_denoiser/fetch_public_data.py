from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import shutil
import time
import urllib.request
import zipfile
from pathlib import Path


ZENODO_API = "https://zenodo.org/api/records/4060432"
ESC50_ARCHIVE = "https://github.com/karolpiczak/ESC-50/archive/refs/heads/master.zip"
DNS_ARCHIVE = "https://github.com/microsoft/DNS-Challenge/archive/refs/heads/master.zip"


def download(url: str, output: Path, expected_md5: str | None = None) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists() and expected_md5:
        digest = hashlib.md5()
        with output.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest().lower() == expected_md5.lower():
            print(f"verified existing {output} ({output.stat().st_size} bytes)")
            return
        output.unlink()
    temporary = output.with_suffix(output.suffix + ".part")
    last_error: Exception | None = None
    for attempt in range(8):
        offset = temporary.stat().st_size if temporary.exists() else 0
        request = urllib.request.Request(
            url,
            headers={"User-Agent": "ts3-denoiser-training-kit/1.0", "Accept-Encoding": "identity"},
        )
        if offset:
            request.add_header("Range", f"bytes={offset}-")
        expected_response_bytes = None
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                if offset and response.status != 206:
                    offset = 0
                if response.headers.get("Content-Length"):
                    expected_response_bytes = int(response.headers["Content-Length"])
                mode = "ab" if offset else "wb"
                with temporary.open(mode) as handle:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        handle.write(chunk)
            if expected_response_bytes is not None and temporary.stat().st_size != offset + expected_response_bytes:
                actual = temporary.stat().st_size
                raise RuntimeError(f"incomplete download for {output}: {actual} != {offset + expected_response_bytes}")
            last_error = None
            break
        except Exception as exc:
            last_error = exc
            if attempt == 7:
                break
            delay = min(60, 2 ** attempt)
            print(f"retrying {output} from byte {temporary.stat().st_size if temporary.exists() else 0}: {exc}", flush=True)
            time.sleep(delay)
    if last_error is not None:
        raise last_error
    temporary.replace(output)
    if expected_md5:
        digest = hashlib.md5()
        with output.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest().lower() != expected_md5.lower():
            output.unlink(missing_ok=True)
            raise RuntimeError(f"checksum mismatch for {output}: {digest.hexdigest()} != {expected_md5}")
    print(f"downloaded {output} ({output.stat().st_size} bytes)", flush=True)


def extract_zip(archive: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as source:
        source.extractall(destination)


def fetch_repo(name: str, url: str, root: Path) -> None:
    archive = root / "downloads" / f"{name}.zip"
    destination = root / name
    if destination.exists():
        print(f"already present: {destination}")
        return
    download(url, archive)
    temporary = root / f".{name}-extract"
    if temporary.exists():
        shutil.rmtree(temporary)
    extract_zip(archive, temporary)
    children = [path for path in temporary.iterdir() if path.is_dir()]
    if len(children) != 1:
        raise RuntimeError(f"unexpected archive layout in {archive}")
    children[0].replace(destination)
    shutil.rmtree(temporary)
    print(f"extracted {destination}")


def fetch_fsd50k(root: Path, include_audio: bool, workers: int) -> None:
    with urllib.request.urlopen(ZENODO_API) as response:
        record = json.load(response)
    metadata_names = {
        "FSD50K.ground_truth.zip",
        "FSD50K.metadata.zip",
        "FSD50K.doc.zip",
    }
    selected = []
    for item in record["files"]:
        name = item["key"]
        if name in metadata_names or (include_audio and name.startswith(("FSD50K.dev_audio", "FSD50K.eval_audio"))):
            selected.append(item)
    destination = root / "FSD50K"
    def fetch_item(item: dict) -> None:
        checksum = str(item.get("checksum", ""))
        expected_md5 = checksum.split(":", 1)[1] if checksum.startswith("md5:") else None
        download(item["links"]["self"], destination / item["key"], expected_md5)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as executor:
        list(executor.map(fetch_item, selected))
    for name in metadata_names:
        archive = destination / name
        if archive.exists():
            extract_zip(archive, destination)
    if include_audio:
        print("FSD50K audio uses split ZIP archives. Extract each final .zip with 7-Zip after all .zNN parts finish.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Download public metadata and repositories for TS3 denoiser training.")
    parser.add_argument("--root", type=Path, default=Path("data/public"))
    parser.add_argument("--esc50", action="store_true")
    parser.add_argument("--dns-tools", action="store_true")
    parser.add_argument("--fsd50k", action="store_true")
    parser.add_argument("--fsd50k-audio", action="store_true")
    parser.add_argument("--download-workers", type=int, default=4)
    args = parser.parse_args()
    if not any((args.esc50, args.dns_tools, args.fsd50k, args.fsd50k_audio)):
        parser.error("select at least one dataset option")
    args.root.mkdir(parents=True, exist_ok=True)
    if args.esc50:
        fetch_repo("ESC-50", ESC50_ARCHIVE, args.root)
    if args.dns_tools:
        fetch_repo("DNS-Challenge", DNS_ARCHIVE, args.root)
        print("DNS audio is intentionally not downloaded automatically; select corpora using the official DNS scripts.")
    if args.fsd50k or args.fsd50k_audio:
        fetch_fsd50k(args.root, args.fsd50k_audio, args.download_workers)


if __name__ == "__main__":
    main()
