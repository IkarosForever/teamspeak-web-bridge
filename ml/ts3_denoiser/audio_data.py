from __future__ import annotations

import json
import math
import multiprocessing as mp
import random
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from scipy.signal import fftconvolve, resample_poly
import torch
from torch.utils.data import Dataset


def read_manifest(path: Path, split: str) -> list[dict[str, Any]]:
    records = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            record = json.loads(line)
            if record.get("split") == split:
                records.append(record)
    return records


def load_mono(path: str, target_rate: int) -> np.ndarray:
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    audio = np.mean(audio, axis=1, dtype=np.float32)
    if rate != target_rate:
        divisor = math.gcd(rate, target_rate)
        audio = resample_poly(audio, target_rate // divisor, rate // divisor).astype(np.float32)
    return np.nan_to_num(audio, copy=False)


def fit_continuous(audio: np.ndarray, length: int, rng: random.Random) -> np.ndarray:
    if len(audio) >= length:
        start = rng.randint(0, len(audio) - length)
        return audio[start : start + length].copy()
    if not len(audio):
        return np.zeros(length, dtype=np.float32)
    repetitions = math.ceil((length + len(audio)) / len(audio))
    tiled = np.tile(audio, repetitions)
    start = rng.randint(0, len(audio) - 1)
    return tiled[start : start + length].copy()


def fit_impulsive(audio: np.ndarray, length: int, sample_rate: int, rng: random.Random) -> np.ndarray:
    """Place short events at irregular intervals instead of periodic tiling."""
    if not len(audio):
        return np.zeros(length, dtype=np.float32)
    if len(audio) >= length:
        start = rng.randint(0, len(audio) - length)
        return audio[start : start + length].copy()
    output = np.zeros(length, dtype=np.float32)
    event = audio.copy()
    activity = np.flatnonzero(np.abs(event) > max(float(np.max(np.abs(event))) * 0.02, 1e-5))
    if len(activity):
        event = event[max(0, int(activity[0]) - 64) : min(len(event), int(activity[-1]) + 65)]
    cursor = rng.randint(0, max(0, min(length - 1, length // 5)))
    while cursor < length:
        gain = 10.0 ** (rng.uniform(-9.0, 4.0) / 20.0)
        available = min(len(event), length - cursor)
        output[cursor : cursor + available] += event[:available] * gain
        minimum_gap = max(240, len(event) // 3)
        maximum_gap = max(minimum_gap + 1, int(0.8 * sample_rate))
        cursor += available + rng.randint(minimum_gap, maximum_gap)
    return output


def fit_pair(
    noisy: np.ndarray, clean: np.ndarray, length: int, rng: random.Random
) -> tuple[np.ndarray, np.ndarray]:
    """Crop or pad a recorded pair without changing sample alignment."""
    available = min(len(noisy), len(clean))
    if available >= length:
        start = rng.randint(0, available - length)
        return noisy[start : start + length].copy(), clean[start : start + length].copy()
    noisy_output = np.zeros(length, dtype=np.float32)
    clean_output = np.zeros(length, dtype=np.float32)
    if available:
        destination = rng.randint(0, length - available)
        noisy_output[destination : destination + available] = noisy[:available]
        clean_output[destination : destination + available] = clean[:available]
    return noisy_output, clean_output


def rms(audio: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)) + 1e-12))


def peak_normalize_pair(noisy: np.ndarray, clean: np.ndarray, peak: float) -> tuple[np.ndarray, np.ndarray]:
    current = max(float(np.max(np.abs(noisy))), float(np.max(np.abs(clean))), 1e-6)
    scale = min(1.0, peak / current)
    return (noisy * scale).astype(np.float32), (clean * scale).astype(np.float32)


class DynamicMixDataset(Dataset):
    def __init__(self, config: dict[str, Any], split: str, length: int) -> None:
        self.config = config
        self.audio = config["audio"]
        self.data = config["data"]
        self.sample_rate = int(self.audio["sample_rate"])
        self.segment_samples = int(round(self.sample_rate * float(self.audio["segment_seconds"])))
        hop = int(self.audio["hop_length"])
        self.segment_samples -= self.segment_samples % hop
        self.length = length
        self.split = split
        # DataLoader workers are persistent during formal training. Keep the
        # epoch in shared memory so their deterministic mix seeds still change.
        self._epoch = mp.Value("i", 0)
        records = read_manifest(Path(self.data["manifest"]), split)
        self.clean = [r for r in records if r["role"] == "clean"]
        self.rirs = [r for r in records if r["role"] == "rir"]
        self.paired = [r for r in records if r["role"] == "paired"]
        self.noise_by_category: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for record in records:
            if record["role"] == "noise":
                self.noise_by_category[record.get("category", "background")].append(record)
        if not self.clean:
            raise ValueError(f"manifest has no clean records for split={split}")
        if not self.noise_by_category:
            raise ValueError(f"manifest has no noise records for split={split}")
        weights = self.data["noise_category_weights"]
        self.noise_categories = [name for name in self.noise_by_category if self.noise_by_category[name]]
        self.noise_weights = [float(weights.get(name, 1.0)) for name in self.noise_categories]
        self.impulsive_categories = set(
            self.data.get("impulsive_categories", ["keyboard", "mouse", "keyboard_mouse"])
        )
        self.base_seed = int(config["training"]["seed"]) + (0 if split == "train" else 1_000_000)

    def set_epoch(self, epoch: int) -> None:
        with self._epoch.get_lock():
            self._epoch.value = int(epoch)

    def scenario_for_index(self, index: int) -> str:
        """Return the deterministic scenario selected for a dataset index."""
        epoch_term = self._epoch.value * 104_729 if self.split == self.data["train_split"] else 0
        rng = random.Random(self.base_seed + epoch_term + index * 7919)
        names = list(self.data["scenario_probabilities"])
        probabilities = [float(self.data["scenario_probabilities"][name]) for name in names]
        return rng.choices(names, weights=probabilities, k=1)[0]

    def __len__(self) -> int:
        return self.length

    def _load_record(self, record: dict[str, Any], rng: random.Random, impulsive: bool = False) -> np.ndarray:
        audio = load_mono(record["path"], self.sample_rate)
        return fit_impulsive(audio, self.segment_samples, self.sample_rate, rng) if impulsive else fit_continuous(
            audio, self.segment_samples, rng
        )

    def _speech(self, rng: random.Random) -> np.ndarray:
        last_error: Exception | None = None
        for _ in range(8):
            try:
                clean = self._load_record(rng.choice(self.clean), rng)
                break
            except (OSError, RuntimeError, ValueError) as error:
                last_error = error
        else:
            raise RuntimeError("unable to load a clean speech record after 8 attempts") from last_error
        if self.rirs and rng.random() < float(self.data["rir_probability"]):
            try:
                rir = load_mono(rng.choice(self.rirs)["path"], self.sample_rate)
            except (OSError, RuntimeError, ValueError):
                rir = np.empty(0, dtype=np.float32)
            if len(rir):
                rir = rir[: min(len(rir), self.sample_rate * 3)]
                rir /= max(float(np.sqrt(np.sum(rir * rir))), 1e-6)
                clean = fftconvolve(clean, rir, mode="full")[: self.segment_samples].astype(np.float32)
        gain_db = rng.uniform(*map(float, self.data.get("clean_gain_db", [-12.0, 3.0])))
        clean *= 10.0 ** (gain_db / 20.0)
        return clean

    def _paired(self, rng: random.Random) -> tuple[np.ndarray, np.ndarray]:
        if not self.paired:
            raise RuntimeError(f"manifest has no paired records for split={self.split}")
        last_error: Exception | None = None
        for _ in range(8):
            record = rng.choice(self.paired)
            try:
                noisy = load_mono(record["noisy_path"], self.sample_rate)
                clean = load_mono(record["clean_path"], self.sample_rate)
                return fit_pair(noisy, clean, self.segment_samples, rng)
            except (OSError, RuntimeError, ValueError, KeyError) as error:
                last_error = error
        raise RuntimeError("unable to load a paired record after 8 attempts") from last_error

    def _noise(self, rng: random.Random) -> tuple[np.ndarray, str]:
        category = rng.choices(self.noise_categories, weights=self.noise_weights, k=1)[0]
        impulsive = category in self.impulsive_categories
        last_error: Exception | None = None
        for _ in range(8):
            try:
                return self._load_record(rng.choice(self.noise_by_category[category]), rng, impulsive), category
            except (OSError, RuntimeError, ValueError) as error:
                last_error = error
        raise RuntimeError(f"unable to load noise category {category} after 8 attempts") from last_error

    def _scale_noise(self, clean: np.ndarray, noise: np.ndarray, category: str, rng: random.Random) -> np.ndarray:
        impulsive = category in self.impulsive_categories
        if impulsive:
            clean_peak = max(float(np.max(np.abs(clean))), 1e-4)
            noise_peak = max(float(np.max(np.abs(noise))), 1e-6)
            ratio_db = rng.uniform(*map(float, self.data.get("impulsive_peak_ratio_db", [-12.0, 12.0])))
            return noise * (clean_peak * (10.0 ** (ratio_db / 20.0)) / noise_peak)
        clean_level = rms(clean)
        noise_level = rms(noise)
        snr_db = rng.uniform(*map(float, self.data["snr_db"]))
        desired_noise = clean_level / (10.0 ** (snr_db / 20.0))
        return noise * (desired_noise / max(noise_level, 1e-6))

    def __getitem__(self, index: int) -> tuple[torch.Tensor, torch.Tensor]:
        epoch_term = self._epoch.value * 104_729 if self.split == self.data["train_split"] else 0
        rng = random.Random(self.base_seed + epoch_term + index * 7919)
        names = list(self.data["scenario_probabilities"])
        probabilities = [float(self.data["scenario_probabilities"][name]) for name in names]
        scenario = rng.choices(names, weights=probabilities, k=1)[0]
        if scenario == "paired":
            noisy, clean = self._paired(rng)
        else:
            clean = self._speech(rng)

        if scenario == "mixed":
            noise, category = self._noise(rng)
            noise = self._scale_noise(clean, noise, category, rng)
            if rng.random() < float(self.data.get("second_noise_probability", 0.3)):
                second, second_category = self._noise(rng)
                noise += self._scale_noise(clean, second, second_category, rng)
            noisy = clean + noise
        elif scenario == "paired":
            pass
        elif scenario == "clean_protection":
            noisy = clean.copy()
        elif scenario == "noise_only":
            noisy, _ = self._noise(rng)
            clean = np.zeros_like(noisy)
        else:
            noisy = np.zeros(self.segment_samples, dtype=np.float32)
            clean = np.zeros_like(noisy)

        peak = rng.uniform(*map(float, self.data["peak_range"]))
        noisy, clean = peak_normalize_pair(noisy, clean, peak)
        return torch.from_numpy(noisy), torch.from_numpy(clean)
