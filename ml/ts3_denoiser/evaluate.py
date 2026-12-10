from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader

from audio_data import DynamicMixDataset
from model import TS3GTCRN
from train import stft


def inverse_stft(spectrum: torch.Tensor, config: dict, window: torch.Tensor) -> torch.Tensor:
    settings = config["audio"]
    n_fft = int(settings["n_fft"])
    hop = int(settings["hop_length"])
    complex_spectrum = torch.view_as_complex(spectrum.contiguous())
    frames = torch.fft.irfft(complex_spectrum, n=n_fft, dim=1).transpose(1, 2)
    frames = frames * window.view(1, 1, -1)
    output_length = (frames.shape[1] - 1) * hop + n_fft
    output = torch.zeros(frames.shape[0], output_length, device=frames.device)
    normalization = torch.zeros(output_length, device=frames.device)
    window_square = window.square()
    for frame in range(frames.shape[1]):
        start = frame * hop
        output[:, start : start + n_fft] += frames[:, frame]
        normalization[start : start + n_fft] += window_square
    return output / normalization.clamp_min(1e-8)


def si_sdr(estimate: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    estimate = estimate - estimate.mean(dim=-1, keepdim=True)
    target = target - target.mean(dim=-1, keepdim=True)
    scale = (estimate * target).sum(dim=-1, keepdim=True) / target.square().sum(dim=-1, keepdim=True).clamp_min(1e-8)
    projected = scale * target
    noise = estimate - projected
    return 10 * torch.log10(projected.square().sum(dim=-1).clamp_min(1e-8) / noise.square().sum(dim=-1).clamp_min(1e-8))


def waveform_sdr(estimate: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    error = estimate - target
    return 10 * torch.log10(
        target.square().sum(dim=-1).clamp_min(1e-12)
        / error.square().sum(dim=-1).clamp_min(1e-12)
    )


def power_ratio_db(numerator: torch.Tensor, denominator: torch.Tensor) -> torch.Tensor:
    return 10 * torch.log10(
        numerator.square().mean().clamp_min(1e-12)
        / denominator.square().mean().clamp_min(1e-12)
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate a checkpoint on deterministic dynamic mixtures.")
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("--config", type=Path, default=Path("config.json"))
    parser.add_argument("--split", default="validation")
    parser.add_argument("--samples", type=int, default=100)
    parser.add_argument("--output", type=Path, default=Path("artifacts/evaluation.json"))
    args = parser.parse_args()
    checkpoint = torch.load(args.checkpoint, map_location="cpu")
    config = checkpoint.get("config") or json.loads(args.config.read_text(encoding="utf-8"))
    dataset = DynamicMixDataset(config, args.split, args.samples)
    dataset.set_epoch(0)
    loader = DataLoader(dataset, batch_size=1, num_workers=0)
    model = TS3GTCRN(config).eval()
    model.load_state_dict(checkpoint["model"])
    window = torch.sqrt(torch.hann_window(int(config["audio"]["window_length"])))
    improvements: list[float] = []
    mixed_improvements: list[float] = []
    paired_improvements: list[float] = []
    clean_protection_sdrs: list[float] = []
    clean_protection_gain_errors: list[float] = []
    output_ratios: list[float] = []
    silence_output_levels: list[float] = []
    with torch.no_grad():
        for index, (noisy, clean) in enumerate(loader):
            scenario = dataset.scenario_for_index(index)
            noisy_spectrum = stft(noisy, config, window)
            enhanced_spectrum, _, _ = model(noisy_spectrum)
            enhanced = inverse_stft(enhanced_spectrum, config, window)
            usable = enhanced.shape[-1]
            noisy = noisy[..., :usable]
            clean = clean[..., :usable]
            trim = int(config["audio"]["hop_length"])
            if usable > trim * 2:
                noisy, clean, enhanced = noisy[..., trim:-trim], clean[..., trim:-trim], enhanced[..., trim:-trim]
            clean_power = float(clean.square().mean())
            if scenario in {"mixed", "paired"} and clean_power > 1e-8:
                improvement = float(si_sdr(enhanced, clean) - si_sdr(noisy, clean))
                improvements.append(improvement)
                (mixed_improvements if scenario == "mixed" else paired_improvements).append(improvement)
            elif scenario == "clean_protection" and clean_power > 1e-8:
                clean_protection_sdrs.append(float(waveform_sdr(enhanced, clean)))
                clean_protection_gain_errors.append(float(power_ratio_db(enhanced, clean)))
            elif scenario == "noise_only" and float(noisy.square().mean()) > 1e-12:
                output_ratios.append(float(power_ratio_db(enhanced, noisy)))
            elif scenario == "silence":
                silence_output_levels.append(
                    float(10 * torch.log10(enhanced.square().mean().clamp_min(1e-12)))
                )
    report = {
        "checkpoint": str(args.checkpoint),
        "split": args.split,
        "samples": args.samples,
        "meanSiSdrImprovementDb": float(np.mean(improvements)) if improvements else None,
        "meanMixedSiSdrImprovementDb": float(np.mean(mixed_improvements)) if mixed_improvements else None,
        "meanPairedSiSdrImprovementDb": float(np.mean(paired_improvements)) if paired_improvements else None,
        "meanCleanProtectionSdrDb": float(np.mean(clean_protection_sdrs)) if clean_protection_sdrs else None,
        "meanCleanProtectionGainErrorDb": (
            float(np.mean(clean_protection_gain_errors)) if clean_protection_gain_errors else None
        ),
        "meanNoiseOnlyOutputRatioDb": float(np.mean(output_ratios)) if output_ratios else None,
        "meanSilenceOutputLevelDbfs": float(np.mean(silence_output_levels)) if silence_output_levels else None,
        "speechExamples": len(improvements),
        "mixedExamples": len(mixed_improvements),
        "pairedExamples": len(paired_improvements),
        "cleanProtectionExamples": len(clean_protection_sdrs),
        "noiseOnlyExamples": len(output_ratios),
        "silenceExamples": len(silence_output_levels),
        "note": (
            "SI-SDR improvement applies only to noisy speech scenarios. Clean input "
            "transparency and noise-only suppression are evaluated separately."
        ),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
