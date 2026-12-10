from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from model import TS3GTCRN


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("--frames", type=int, default=20)
    args = parser.parse_args()
    checkpoint = torch.load(args.checkpoint, map_location="cpu")
    config = checkpoint["config"]
    model = TS3GTCRN(config).eval()
    model.load_state_dict(checkpoint["model"])
    session = ort.InferenceSession(str(args.model), providers=["CPUExecutionProvider"])
    frequencies = int(config["audio"]["n_fft"]) // 2 + 1
    state_shape = model.state_shape
    torch_state_1 = torch.zeros(state_shape)
    torch_state_2 = torch.zeros(state_shape)
    ort_state_1 = np.zeros(state_shape, dtype=np.float32)
    ort_state_2 = np.zeros(state_shape, dtype=np.float32)
    generator = torch.Generator().manual_seed(20260711)
    maximum_error = 0.0
    with torch.no_grad():
        for _ in range(args.frames):
            spectrum = torch.randn(1, frequencies, 1, 2, generator=generator) * 0.05
            torch_output, torch_state_1, torch_state_2 = model(spectrum, torch_state_1, torch_state_2)
            ort_output, ort_state_1, ort_state_2 = session.run(
                None,
                {
                    "spectrum": spectrum.numpy(),
                    "state_1": ort_state_1,
                    "state_2": ort_state_2,
                },
            )
            maximum_error = max(maximum_error, float(np.max(np.abs(ort_output - torch_output.numpy()))))
            maximum_error = max(maximum_error, float(np.max(np.abs(ort_state_1 - torch_state_1.numpy()))))
            maximum_error = max(maximum_error, float(np.max(np.abs(ort_state_2 - torch_state_2.numpy()))))
    if maximum_error > 2e-4:
        raise RuntimeError(f"PyTorch/ONNX streaming mismatch: {maximum_error}")
    print(f"verified {args.frames} stateful frames; max_abs_error={maximum_error:.8f}")


if __name__ == "__main__":
    main()
