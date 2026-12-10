from __future__ import annotations

import csv
import json
import random
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

from audio_data import DynamicMixDataset, fit_impulsive, fit_pair
from evaluate import power_ratio_db, waveform_sdr
from model import TS3GTCRN
from public_corpora import audit, build_dns, build_esc50, build_fsd50k, detect_dns_role


def write_tone(path: Path, seconds: float = 0.1) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(path, np.zeros(int(48000 * seconds), dtype=np.float32), 48000, subtype="FLOAT")


class PublicCorpusTests(unittest.TestCase):
    def test_esc50_preserves_folds_and_categories(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = [
                {"filename": "1-1-A-0.wav", "fold": "1", "target": "0", "category": "keyboard_typing", "esc10": "False", "src_file": "10", "take": "A"},
                {"filename": "5-2-A-1.wav", "fold": "5", "target": "1", "category": "mouse_click", "esc10": "False", "src_file": "20", "take": "A"},
            ]
            for row in rows:
                write_tone(root / "audio" / row["filename"])
            metadata = root / "meta" / "esc50.csv"
            metadata.parent.mkdir(parents=True)
            with metadata.open("w", encoding="utf-8", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
                writer.writeheader()
                writer.writerows(rows)
            records = build_esc50(root)
            self.assertEqual([record["category"] for record in records], ["keyboard", "mouse"])
            self.assertEqual([record["split"] for record in records], ["train", "test"])

    def test_fsd50k_filters_speech_and_keeps_per_clip_license(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for stem in ("100", "101"):
                write_tone(root / "FSD50K.dev_audio" / f"{stem}.wav")
            ground_truth = root / "FSD50K.ground_truth"
            ground_truth.mkdir(parents=True)
            with (ground_truth / "dev.csv").open("w", encoding="utf-8", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=["fname", "labels", "mids", "split"])
                writer.writeheader()
                writer.writerow({"fname": "100", "labels": "Typing", "mids": "x", "split": "train"})
                writer.writerow({"fname": "101", "labels": "Speech", "mids": "y", "split": "val"})
            with (ground_truth / "eval.csv").open("w", encoding="utf-8", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=["fname", "labels", "mids"])
                writer.writeheader()
            metadata = root / "FSD50K.metadata"
            metadata.mkdir()
            (metadata / "dev_clips_info_FSD50K.json").write_text(
                json.dumps({"100": {"license": "CC0"}, "101": {"license": "CC-BY"}}), encoding="utf-8"
            )
            (metadata / "eval_clips_info_FSD50K.json").write_text("{}", encoding="utf-8")
            records = build_fsd50k(root, include_background=True)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["category"], "keyboard")
            self.assertEqual(records[0]["license"], "CC0")

    def test_audit_rejects_group_leakage(self) -> None:
        base = {"path": "a.wav", "role": "noise", "category": "keyboard", "source": "test", "license": "owned", "group_id": "same"}
        first = {**base, "split": "train"}
        second = {**base, "path": "b.wav", "split": "validation"}
        self.assertTrue(any("group split leakage" in error for error in audit([first, second])))

    def test_impulsive_audio_is_not_periodically_tiled(self) -> None:
        event = np.zeros(200, dtype=np.float32)
        event[10] = 1.0
        output = fit_impulsive(event, 48000, 48000, random.Random(7))
        positions = np.flatnonzero(np.abs(output) > 0.1)
        self.assertGreaterEqual(len(positions), 2)
        gaps = np.diff(positions)
        self.assertGreater(len(set(gaps.tolist())), 1)

    def test_fit_pair_preserves_alignment(self) -> None:
        audio = np.arange(1000, dtype=np.float32)
        noisy, clean = fit_pair(audio, audio.copy(), 320, random.Random(9))
        np.testing.assert_array_equal(noisy, clean)
        self.assertEqual(len(noisy), 320)

    def test_dynamic_dataset_loads_recorded_pair_as_one_scenario(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            signal = np.sin(2 * np.pi * 440 * np.arange(48000) / 48000).astype(np.float32) * 0.2
            paired = root / "paired.wav"
            sf.write(paired, signal, 48000, subtype="FLOAT")
            manifest = root / "manifest.jsonl"
            records = [
                {
                    "path": str(paired),
                    "noisy_path": str(paired),
                    "clean_path": str(paired),
                    "role": "paired",
                    "category": "keyboard_mouse_real",
                    "split": "train",
                },
                {"path": str(paired), "role": "clean", "category": "speech", "split": "train"},
                {"path": str(paired), "role": "noise", "category": "keyboard", "split": "train"},
            ]
            manifest.write_text(
                "".join(json.dumps(record) + "\n" for record in records), encoding="utf-8"
            )
            config = {
                "audio": {"sample_rate": 48000, "segment_seconds": 0.5, "hop_length": 512},
                "data": {
                    "manifest": str(manifest),
                    "train_split": "train",
                    "scenario_probabilities": {"paired": 1.0},
                    "noise_category_weights": {"keyboard": 1.0},
                    "peak_range": [0.5, 0.5],
                    "rir_probability": 0.0,
                },
                "training": {"seed": 1},
            }
            noisy, clean = DynamicMixDataset(config, "train", 1)[0]
            np.testing.assert_allclose(noisy.numpy(), clean.numpy(), atol=1e-6)

    def test_dataset_reports_the_same_deterministic_scenario_it_uses(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            audio = root / "audio.wav"
            write_tone(audio, 1.0)
            manifest = root / "manifest.jsonl"
            records = [
                {"path": str(audio), "role": "clean", "category": "speech", "split": "validation"},
                {"path": str(audio), "role": "noise", "category": "keyboard", "split": "validation"},
            ]
            manifest.write_text("".join(json.dumps(record) + "\n" for record in records), encoding="utf-8")
            config = {
                "audio": {"sample_rate": 48000, "segment_seconds": 0.5, "hop_length": 512},
                "data": {
                    "manifest": str(manifest),
                    "train_split": "train",
                    "scenario_probabilities": {"clean_protection": 1.0},
                    "noise_category_weights": {"keyboard": 1.0},
                    "peak_range": [0.5, 0.5],
                    "clean_gain_db": [0.0, 0.0],
                    "rir_probability": 0.0,
                },
                "training": {"seed": 1},
            }
            dataset = DynamicMixDataset(config, "validation", 1)
            self.assertEqual(dataset.scenario_for_index(0), "clean_protection")
            noisy, clean = dataset[0]
            np.testing.assert_allclose(noisy.numpy(), clean.numpy(), atol=1e-6)

    def test_clean_protection_metrics_measure_transparency_without_sisdr_delta(self) -> None:
        target = torch.linspace(-0.5, 0.5, 4096).unsqueeze(0)
        estimate = target * 0.99
        self.assertGreater(float(waveform_sdr(estimate, target)), 30.0)
        self.assertLess(abs(float(power_ratio_db(estimate, target))), 0.5)

    def test_identity_mask_model_starts_as_exact_spectral_passthrough(self) -> None:
        config = {
            "audio": {"sample_rate": 48000, "n_fft": 1024},
            "model": {
                "erb_linear_bins": 129,
                "erb_bands": 128,
                "channels": 16,
                "hidden_size": 16,
                "dpgrnn_blocks": 2,
                "identity_mask": True,
            },
        }
        model = TS3GTCRN(config).eval()
        spectrum = torch.randn(2, 513, 5, 2)
        with torch.no_grad():
            enhanced, _, _ = model(spectrum)
        torch.testing.assert_close(enhanced, spectrum, atol=1e-6, rtol=1e-6)

    def test_dns_clean_split_is_isolated_by_official_speaker_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            clean = root / "clean"
            first = clean / "read_speech" / "book_a_reader_00042_0_seg1.wav"
            second = clean / "read_speech" / "book_b_reader_00042_1_seg1.wav"
            write_tone(first)
            write_tone(second)
            filelists = root / "filelists"
            filelists.mkdir()
            with (filelists / "english_read_speech.csv").open("w", encoding="utf-8", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=["filename", "speaker_id"])
                writer.writeheader()
                writer.writerow({"filename": r"read_speech\book_a_reader_00042_0_seg1.wav", "speaker_id": "reader-42"})
                writer.writerow({"filename": r"read_speech\book_b_reader_00042_1_seg1.wav", "speaker_id": "reader-42"})
            records = build_dns([(clean, "clean")], 10, 5, filelists)
            self.assertEqual({record["group_id"] for record in records}, {"DNS-Challenge:speaker:reader-42"})
            self.assertEqual(len({record["split"] for record in records}), 1)

    def test_dns_tree_role_detection(self) -> None:
        self.assertEqual(detect_dns_role(Path("datasets_fullband/clean_fullband/read_speech/a.wav")), "clean")
        self.assertEqual(detect_dns_role(Path("datasets_fullband/noise_fullband/a.wav")), "noise")
        self.assertEqual(detect_dns_role(Path("datasets_fullband/impulse_responses/room/a.wav")), "rir")
        self.assertIsNone(detect_dns_role(Path("datasets_fullband/unknown/a.wav")))


if __name__ == "__main__":
    unittest.main()
