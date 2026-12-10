from __future__ import annotations

import ctypes
import json
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


PROJECT = Path(__file__).resolve().parent
DATA = Path(r"D:\data")
RUN = DATA / "runs" / "ts3-gtcrn-v1"
FINAL = DATA / "final" / "ts3-gtcrn-v1"
STATUS = RUN / "pipeline-status.json"


def write_status(stage: str, detail: str = "") -> None:
    RUN.mkdir(parents=True, exist_ok=True)
    temporary = STATUS.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(
            {
                "stage": stage,
                "detail": detail,
                "updatedUtc": datetime.now(timezone.utc).isoformat(),
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    temporary.replace(STATUS)


def process_exists(pid: int) -> bool:
    process = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
    if not process:
        return False
    ctypes.windll.kernel32.CloseHandle(process)
    return True


def wait_for_dns() -> None:
    log_root = DATA / "logs" / "download"
    current_file = log_root / "dns-download.current"
    pid_file = log_root / "dns-download.pid"
    write_status("waiting-for-dns", "download and extraction are still running")
    while True:
        current = Path(current_file.read_text(encoding="ascii").strip())
        output = current.read_text(encoding="utf-8", errors="replace") if current.exists() else ""
        if "DNS quality subset ready at" in output:
            return
        pid = int(pid_file.read_text(encoding="ascii").strip())
        if not process_exists(pid):
            error_file = current.with_name(current.name.replace(".out.log", ".err.log"))
            error = error_file.read_text(encoding="utf-8", errors="replace") if error_file.exists() else ""
            raise RuntimeError(f"DNS downloader stopped before completion.\n{error[-4000:]}")
        time.sleep(60)


def run_command(name: str, command: list[str], cwd: Path = PROJECT) -> None:
    write_status(name, " ".join(command))
    log = RUN / f"{name}.log"
    with log.open("a", encoding="utf-8") as handle:
        handle.write(f"\n[{datetime.now(timezone.utc).isoformat()}] {' '.join(command)}\n")
        handle.flush()
        subprocess.run(command, cwd=cwd, stdout=handle, stderr=subprocess.STDOUT, check=True)


def make_config() -> Path:
    config = json.loads((PROJECT / "config.json").read_text(encoding="utf-8"))
    config["data"]["manifest"] = str(DATA / "manifests" / "manifest.jsonl")
    config["training"].update(
        {
            "batch_size": 48,
            "num_workers": 8,
            "epochs": 50,
            "steps_per_epoch": 2000,
            "validation_steps": 250,
            "log_interval": 50,
            "prefetch_factor": 4,
            "checkpoint_dir": str(RUN / "checkpoints"),
        }
    )
    output = RUN / "config.json"
    output.write_text(json.dumps(config, indent=2), encoding="utf-8")
    return output


def main() -> None:
    RUN.mkdir(parents=True, exist_ok=True)
    FINAL.mkdir(parents=True, exist_ok=True)
    try:
        wait_for_dns()
        python = sys.executable
        manifests = DATA / "manifests"
        dns_manifest = manifests / "dns.jsonl"
        final_manifest = manifests / "manifest.jsonl"
        run_command(
            "build-dns-manifest",
            [
                python,
                "public_corpora.py",
                "dns",
                "--auto",
                str(DATA / "public" / "DNS5-quality" / "datasets_fullband"),
                "--speaker-filelists",
                str(DATA / "public" / "DNS-Challenge" / "filelists_headset"),
                "--output",
                str(dns_manifest),
            ],
        )
        run_command(
            "merge-manifests",
            [
                python,
                "public_corpora.py",
                "merge",
                str(dns_manifest),
                str(manifests / "esc50-48k.jsonl"),
                str(manifests / "fsd50k-48k.jsonl"),
                "--output",
                str(final_manifest),
            ],
        )
        run_command("audit-manifest", [python, "public_corpora.py", "audit", str(final_manifest)])
        config = make_config()
        run_command("tests", [python, "test_pipeline.py", "-q"])
        run_command("training", [python, "-u", "train.py", "--config", str(config)])

        checkpoint = RUN / "checkpoints" / "ts3_gtcrn_best.pt"
        model = FINAL / "ts3_gtcrn_stream.onnx"
        run_command("export-onnx", [python, "export_onnx.py", str(checkpoint), "--output", str(model)])
        run_command("verify-streaming", [python, "verify_streaming.py", str(checkpoint), str(model), "--frames", "100"])
        run_command(
            "evaluation",
            [
                python,
                "evaluate.py",
                str(checkpoint),
                "--config",
                str(config),
                "--samples",
                "200",
                "--output",
                str(FINAL / "evaluation.json"),
            ],
        )

        artifacts = PROJECT / "artifacts"
        artifacts.mkdir(exist_ok=True)
        shutil.copy2(model, artifacts / "ts3_gtcrn_stream.onnx")
        shutil.copy2(model.with_suffix(".json"), artifacts / "ts3_gtcrn_stream.json")
        run_command("verify-browser-dsp", ["node.exe", str(PROJECT / "browser" / "verify-dsp.js")])
        run_command("verify-browser-wasm", ["npm.cmd", "run", "verify:wasm"], PROJECT / "browser")

        shutil.copy2(checkpoint, FINAL / "ts3_gtcrn_best.pt")
        shutil.copy2(config, FINAL / "config.json")
        shutil.copy2(final_manifest, FINAL / "manifest.jsonl")
        write_status("complete", str(FINAL))
    except Exception as error:
        write_status("failed", repr(error))
        raise


if __name__ == "__main__":
    main()
