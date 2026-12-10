from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import re
import shutil
import subprocess
import tarfile
import urllib.request
from pathlib import Path

AZURE_ROOT = "https://dnschallengepublic.blob.core.windows.net/dns5archive/V5_training_dataset"
DOWNLOAD_CHUNK_BYTES = 256 * 1024 * 1024


def parse_blobs(script: Path) -> list[str]:
    text = script.read_text(encoding="utf-8")
    match = re.search(r"BLOB_NAMES=\((.*?)\)", text, flags=re.DOTALL)
    if not match:
        raise RuntimeError(f"BLOB_NAMES not found in {script}")
    return [line.strip() for line in match.group(1).splitlines() if line.strip() and not line.lstrip().startswith("#")]


def remote_size(url: str) -> int:
    request = urllib.request.Request(
        url,
        method="HEAD",
        headers={"User-Agent": "ts3-denoiser-training-kit/1.0", "Accept-Encoding": "identity"},
    )
    with urllib.request.urlopen(request) as response:
        return int(response.headers["Content-Length"])


def curl_download(url: str, output: Path, expected_size: int) -> None:
    if output.exists() and output.stat().st_size == expected_size:
        print(f"verified existing size {output} ({expected_size} bytes)", flush=True)
        return
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".part")
    if temporary.exists() and temporary.stat().st_size == expected_size:
        temporary.replace(output)
        print(f"promoted complete temporary file {output} ({expected_size} bytes)", flush=True)
        return
    if temporary.exists() and temporary.stat().st_size > expected_size:
        temporary.unlink()
    if temporary.exists() and temporary.stat().st_size == 0:
        temporary.unlink()

    # Azure supports byte ranges, but curl's automatic -C resume can reject these
    # blobs because the HEAD response omits Accept-Ranges. Fetch validated fixed
    # ranges instead so a retry can never duplicate or corrupt completed bytes.
    while not temporary.exists() or temporary.stat().st_size < expected_size:
        start = temporary.stat().st_size if temporary.exists() else 0
        end = min(expected_size - 1, start + DOWNLOAD_CHUNK_BYTES - 1)
        chunk = temporary.with_suffix(temporary.suffix + ".chunk")
        chunk.unlink(missing_ok=True)
        command = [
            "curl.exe", "-L", "--fail", "--retry", "12", "--retry-all-errors",
            "--retry-delay", "3", "--connect-timeout", "30", "--speed-time", "90",
            "--speed-limit", "1024", "--header", f"Range: bytes={start}-{end}",
            "--output", str(chunk), url,
        ]
        result = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode != 0:
            chunk.unlink(missing_ok=True)
            raise RuntimeError(f"curl failed with code {result.returncode}: {url}")
        wanted = end - start + 1
        actual = chunk.stat().st_size
        if actual != wanted:
            chunk.unlink(missing_ok=True)
            raise RuntimeError(f"range size mismatch for {url}: {actual} != {wanted}")
        with temporary.open("ab") as target, chunk.open("rb") as source:
            shutil.copyfileobj(source, target, length=8 * 1024 * 1024)
        chunk.unlink()
        completed = temporary.stat().st_size
        print(
            f"downloading {output.name}: {completed}/{expected_size} "
            f"({completed * 100.0 / expected_size:.1f}%)",
            flush=True,
        )

    if temporary.stat().st_size != expected_size:
        raise RuntimeError(f"size mismatch for {temporary}: {temporary.stat().st_size} != {expected_size}")
    temporary.replace(output)
    print(f"downloaded {output} ({expected_size} bytes)", flush=True)


def extract_tar(archive: Path, destination: Path) -> None:
    marker = archive.with_suffix(archive.suffix + ".extracted")
    if marker.exists():
        return
    destination.mkdir(parents=True, exist_ok=True)
    print(f"extracting {archive} -> {destination}")
    with tarfile.open(archive, mode="r:*") as source:
        source.extractall(destination, filter="data")
    marker.write_text("ok\n", encoding="ascii")


def combine_parts(parts: list[Path], output: Path) -> None:
    if output.exists():
        return
    temporary = output.with_suffix(output.suffix + ".part")
    with temporary.open("wb") as target:
        for part in parts:
            print(f"combining {part.name}")
            with part.open("rb") as source:
                shutil.copyfileobj(source, target, length=8 * 1024 * 1024)
    temporary.replace(output)


def grouped_archives(paths: list[Path]) -> list[tuple[list[Path], Path]]:
    groups: dict[str, list[Path]] = {}
    singles: list[tuple[list[Path], Path]] = []
    for path in paths:
        match = re.match(r"(.+\.(?:tar\.gz|tgz))\.part[a-z]+$", path.name)
        if match:
            key = str(path.with_name(match.group(1)))
            groups.setdefault(key, []).append(path)
        else:
            singles.append(([path], path))
    result = singles
    for output, parts in groups.items():
        result.append((sorted(parts), Path(output)))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Download the DNS5 quality subset used by the TS3 denoiser.")
    parser.add_argument("--dns-tools", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--keep-archives", action="store_true")
    args = parser.parse_args()
    headset = parse_blobs(args.dns_tools / "download-dns-challenge-5-headset-training.sh")
    noise_rir = parse_blobs(args.dns_tools / "download-dns-challenge-5-noise-ir.sh")
    clean = [
        blob
        for blob in headset
        if any(name in blob for name in ("read_speech", "vctk_wav48_silence_trimmed", "emotional_speech"))
    ]
    blobs = clean + noise_rir
    archive_root = args.root / "archives"
    extracted_root = args.root / "datasets_fullband"

    def fetch(blob: str) -> Path:
        url = f"{AZURE_ROOT}/{blob}"
        output = archive_root / Path(blob)
        size = remote_size(url)
        curl_download(url, output, size)
        return output

    print(f"downloading {len(blobs)} DNS archives with {args.workers} workers")
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        downloaded = list(executor.map(fetch, blobs))

    clean_paths = [path for path, blob in zip(downloaded, blobs) if blob in clean]
    noise_paths = [path for path, blob in zip(downloaded, blobs) if blob not in clean]
    for parts, archive in grouped_archives(clean_paths):
        if len(parts) > 1:
            combine_parts(parts, archive)
        extract_tar(archive, extracted_root)
        if not args.keep_archives:
            archive.unlink(missing_ok=True)
            for part in parts:
                part.unlink(missing_ok=True)
    for parts, archive in grouped_archives(noise_paths):
        extract_tar(archive, extracted_root)
        if not args.keep_archives:
            archive.unlink(missing_ok=True)
    print(f"DNS quality subset ready at {extracted_root}")


if __name__ == "__main__":
    main()
