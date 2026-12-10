from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from model import TS3GTCRN


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("--output", type=Path, default=Path("artifacts/ts3_gtcrn_stream.onnx"))
    args = parser.parse_args()
    checkpoint = torch.load(args.checkpoint, map_location="cpu")
    config = checkpoint["config"]
    model = TS3GTCRN(config).eval()
    model.load_state_dict(checkpoint["model"])
    frequencies = int(config["audio"]["n_fft"]) // 2 + 1
    state_shape = model.state_shape
    spectrum = torch.zeros(1, frequencies, 1, 2, dtype=torch.float32)
    state_1 = torch.zeros(state_shape, dtype=torch.float32)
    state_2 = torch.zeros(state_shape, dtype=torch.float32)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (spectrum, state_1, state_2),
        args.output,
        input_names=["spectrum", "state_1", "state_2"],
        output_names=["enhanced_spectrum", "next_state_1", "next_state_2"],
        opset_version=17,
        dynamo=False,
        do_constant_folding=True,
    )

    session = ort.InferenceSession(str(args.output), providers=["CPUExecutionProvider"])
    inputs = {
        "spectrum": spectrum.numpy(),
        "state_1": state_1.numpy(),
        "state_2": state_2.numpy(),
    }
    outputs = session.run(None, inputs)
    if outputs[0].shape != (1, frequencies, 1, 2):
        raise RuntimeError(f"unexpected spectrum shape: {outputs[0].shape}")
    if not all(np.isfinite(output).all() for output in outputs):
        raise RuntimeError("ONNX output contains non-finite values")
    metadata = {
        "sampleRate": config["audio"]["sample_rate"],
        "nFft": config["audio"]["n_fft"],
        "windowLength": config["audio"]["window_length"],
        "hopLength": config["audio"]["hop_length"],
        "outputChunkSamples": config["audio"]["output_chunk_samples"],
        "window": config["audio"]["window"],
        "lookaheadFrames": config["audio"]["lookahead_frames"],
        "frequencies": frequencies,
        "stateShape": list(state_shape),
    }
    args.output.with_suffix(".json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"exported and verified {args.output} ({args.output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
