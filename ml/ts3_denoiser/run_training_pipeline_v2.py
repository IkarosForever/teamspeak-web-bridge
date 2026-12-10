from __future__ import annotations

import json
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


PROJECT = Path(__file__).resolve().parent
DATA = Path(r"D:\data")
RUN = DATA / "runs" / "ts3-gtcrn-v2"
FINAL = DATA / "final" / "ts3-gtcrn-v2"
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


def run_command(name: str, command: list[str], cwd: Path = PROJECT) -> None:
    write_status(name, " ".join(command))
    log = RUN / f"{name}.log"
    with log.open("a", encoding="utf-8") as handle:
        handle.write(f"\n[{datetime.now(timezone.utc).isoformat()}] {' '.join(command)}\n")
        handle.flush()
        subprocess.run(
            command,
            cwd=cwd,
            stdout=handle,
            stderr=subprocess.STDOUT,
            check=True,
        )


def make_config() -> Path:
    RUN.mkdir(parents=True, exist_ok=True)
    config = json.loads((PROJECT / "config.json").read_text(encoding="utf-8"))
    config["data"]["manifest"] = str(DATA / "manifests" / "manifest-v2.jsonl")
    config["data"]["scenario_probabilities"] = {
        "mixed": 0.49,
        "paired": 0.20,
        "clean_protection": 0.14,
        "noise_only": 0.12,
        "silence": 0.05,
    }
    config["data"]["noise_category_weights"].update(
        {"keyboard": 6.0, "mouse": 6.0, "keyboard_mouse": 7.0}
    )
    config["model"]["identity_mask"] = True
    config["training"].update(
        {
            "batch_size": 48,
            "num_workers": 8,
            "epochs": 50,
            "steps_per_epoch": 2000,
            "validation_steps": 300,
            "log_interval": 50,
            "prefetch_factor": 4,
            "checkpoint_dir": str(RUN / "checkpoints"),
        }
    )
    output = RUN / "config.json"
    output.write_text(json.dumps(config, indent=2), encoding="utf-8")
    return output


def evaluate(
    python: str, checkpoint: Path, config: Path, split: str, output: Path
) -> dict:
    run_command(
        f"evaluation-{split}",
        [
            python,
            "evaluate.py",
            str(checkpoint),
            "--config",
            str(config),
            "--split",
            split,
            "--samples",
            "500",
            "--output",
            str(output),
        ],
    )
    return json.loads(output.read_text(encoding="utf-8"))


def quality_checks(report: dict) -> dict[str, bool]:
    def above(name: str, threshold: float) -> bool:
        value = report.get(name)
        return value is not None and float(value) > threshold

    def below(name: str, threshold: float) -> bool:
        value = report.get(name)
        return value is not None and float(value) < threshold

    gain_error = report.get("meanCleanProtectionGainErrorDb")
    return {
        "overallDenoisingImproves": above("meanSiSdrImprovementDb", 0.0),
        "syntheticMixedImproves": above("meanMixedSiSdrImprovementDb", 0.0),
        "recordedPairedImproves": above("meanPairedSiSdrImprovementDb", 0.0),
        "cleanProtectionSdrAbove30Db": above("meanCleanProtectionSdrDb", 30.0),
        "cleanProtectionGainErrorBelow0.5Db": (
            gain_error is not None and abs(float(gain_error)) < 0.5
        ),
        "noiseOnlySuppressionExceeds10Db": below("meanNoiseOnlyOutputRatioDb", -10.0),
    }


def main() -> int:
    RUN.mkdir(parents=True, exist_ok=True)
    FINAL.mkdir(parents=True, exist_ok=True)
    try:
        python = sys.executable
        config = make_config()
        run_command("tests", [python, "-m", "unittest", "-v", "test_pipeline.py"])
        run_command("training", [python, "-u", "train.py", "--config", str(config)])

        checkpoint = RUN / "checkpoints" / "ts3_gtcrn_best.pt"
        model = FINAL / "ts3_gtcrn_stream.onnx"
        run_command(
            "export-onnx",
            [python, "export_onnx.py", str(checkpoint), "--output", str(model)],
        )
        run_command(
            "verify-streaming",
            [
                python,
                "verify_streaming.py",
                str(checkpoint),
                str(model),
                "--frames",
                "200",
            ],
        )

        validation = evaluate(
            python, checkpoint, config, "validation", FINAL / "evaluation-validation.json"
        )
        test = evaluate(python, checkpoint, config, "test", FINAL / "evaluation-test.json")

        artifacts = PROJECT / "artifacts"
        artifacts.mkdir(exist_ok=True)
        shutil.copy2(model, artifacts / "ts3_gtcrn_stream.onnx")
        shutil.copy2(model.with_suffix(".json"), artifacts / "ts3_gtcrn_stream.json")
        run_command(
            "verify-browser-dsp", ["node.exe", str(PROJECT / "browser" / "verify-dsp.js")]
        )
        run_command("verify-browser-wasm", ["npm.cmd", "run", "verify:wasm"], PROJECT / "browser")

        shutil.copy2(checkpoint, FINAL / "ts3_gtcrn_best.pt")
        shutil.copy2(config, FINAL / "config.json")
        shutil.copy2(DATA / "manifests" / "manifest-v2.jsonl", FINAL / "manifest.jsonl")

        validation_checks = quality_checks(validation)
        test_checks = quality_checks(test)
        passed = all(validation_checks.values()) and all(test_checks.values())
        quality = {
            "passed": passed,
            "requirements": {
                "noisySpeech": "overall, synthetic mixed, and recorded paired SI-SDR improvement > 0 dB",
                "cleanProtection": "waveform SDR > 30 dB and absolute gain error < 0.5 dB",
                "noiseOnly": "output/input power ratio < -10 dB",
            },
            "validationChecks": validation_checks,
            "testChecks": test_checks,
            "validation": validation,
            "test": test,
        }
        (FINAL / "quality-gate.json").write_text(
            json.dumps(quality, indent=2), encoding="utf-8"
        )
        if not passed:
            write_status("quality-gate-failed", str(FINAL / "quality-gate.json"))
            return 2
        write_status("complete", str(FINAL))
        return 0
    except Exception as error:
        write_status("failed", repr(error))
        raise


if __name__ == "__main__":
    raise SystemExit(main())
