import fs from "node:fs/promises";
import * as ort from "onnxruntime-web/wasm";

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;

const metadata = JSON.parse(await fs.readFile("../artifacts/ts3_gtcrn_stream.json", "utf8"));
const modelBytes = await fs.readFile("../artifacts/ts3_gtcrn_stream.onnx");
const session = await ort.InferenceSession.create(modelBytes, {
  executionProviders: ["wasm"],
  graphOptimizationLevel: "all",
});
const stateSize = metadata.stateShape.reduce((product, value) => product * value, 1);
let state1 = new ort.Tensor("float32", new Float32Array(stateSize), metadata.stateShape);
let state2 = new ort.Tensor("float32", new Float32Array(stateSize), metadata.stateShape);
const spectrumSize = metadata.frequencies * 2;
const startedAt = performance.now();
for (let frame = 0; frame < 20; frame += 1) {
  const spectrum = Float32Array.from({ length: spectrumSize }, (_, index) => 0.01 * Math.sin(frame + index * 0.013));
  const result = await session.run({
    spectrum: new ort.Tensor("float32", spectrum, [1, metadata.frequencies, 1, 2]),
    state_1: state1,
    state_2: state2,
  });
  state1 = result.next_state_1;
  state2 = result.next_state_2;
  if (result.enhanced_spectrum.data.some((value) => !Number.isFinite(value))) {
    throw new Error("WASM output contains non-finite values");
  }
}
const elapsedMs = performance.now() - startedAt;
console.log(JSON.stringify({
  provider: "wasm",
  frames: 20,
  averageInferenceMs: elapsedMs / 20,
  hopBudgetMs: metadata.hopLength / metadata.sampleRate * 1000,
  outputShape: [1, metadata.frequencies, 1, 2],
}));
