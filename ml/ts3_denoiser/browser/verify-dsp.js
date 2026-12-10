"use strict";

await import("./ts3-gtcrn-runtime.js");

class Tensor {
  constructor(type, data, dims) {
    this.type = type;
    this.data = data;
    this.dims = dims;
  }
}

async function main() {
  const { fft, sqrtHann } = globalThis.TS3GtcrnDsp;
  const size = 1024;
  const real = Float32Array.from({ length: size }, (_, index) => Math.sin(index * 0.071) + Math.cos(index * 0.013));
  const original = real.slice();
  const imag = new Float32Array(size);
  fft(real, imag, false);
  fft(real, imag, true);
  let fftError = 0;
  for (let index = 0; index < size; index += 1) fftError = Math.max(fftError, Math.abs(real[index] - original[index]));
  if (fftError > 2e-4) throw new Error(`FFT roundtrip error: ${fftError}`);

  const window = sqrtHann(size);
  let colaError = 0;
  for (let index = 0; index < 512; index += 1) {
    colaError = Math.max(colaError, Math.abs(window[index] ** 2 + window[index + 512] ** 2 - 1));
  }
  if (colaError > 2e-6) throw new Error(`sqrt-Hann COLA error: ${colaError}`);

  const metadata = {
    nFft: 1024,
    windowLength: 1024,
    hopLength: 512,
    outputChunkSamples: 256,
    frequencies: 513,
    stateShape: [2, 65, 8],
  };
  const identitySession = {
    async run(inputs) {
      return {
        enhanced_spectrum: inputs.spectrum,
        next_state_1: inputs.state_1,
        next_state_2: inputs.state_2,
      };
    },
  };
  const runtime = new globalThis.TS3GtcrnRuntime(identitySession, metadata, { Tensor });
  for (let chunkIndex = 0; chunkIndex < 12; chunkIndex += 1) {
    const chunk = Float32Array.from({ length: 256 }, (_, index) => 0.1 * Math.sin((chunkIndex * 256 + index) * 0.03));
    const output = await runtime.push(chunk);
    if (output.length !== 256 || output.some((value) => !Number.isFinite(value))) {
      throw new Error("runtime violated the 256-sample Float32 contract");
    }
  }
  console.log(JSON.stringify({ fftError, colaError, outputSamples: 256 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
