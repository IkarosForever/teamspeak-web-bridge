(() => {
  "use strict";

  function fft(real, imag, inverse = false) {
    const size = real.length;
    for (let i = 1, j = 0; i < size; i += 1) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [real[i], real[j]] = [real[j], real[i]];
        [imag[i], imag[j]] = [imag[j], imag[i]];
      }
    }
    for (let length = 2; length <= size; length <<= 1) {
      const angle = (inverse ? 2 : -2) * Math.PI / length;
      const baseReal = Math.cos(angle);
      const baseImag = Math.sin(angle);
      for (let offset = 0; offset < size; offset += length) {
        let twiddleReal = 1;
        let twiddleImag = 0;
        for (let index = 0; index < length / 2; index += 1) {
          const even = offset + index;
          const odd = even + length / 2;
          const oddReal = real[odd] * twiddleReal - imag[odd] * twiddleImag;
          const oddImag = real[odd] * twiddleImag + imag[odd] * twiddleReal;
          real[odd] = real[even] - oddReal;
          imag[odd] = imag[even] - oddImag;
          real[even] += oddReal;
          imag[even] += oddImag;
          const nextReal = twiddleReal * baseReal - twiddleImag * baseImag;
          twiddleImag = twiddleReal * baseImag + twiddleImag * baseReal;
          twiddleReal = nextReal;
        }
      }
    }
    if (inverse) {
      for (let index = 0; index < size; index += 1) {
        real[index] /= size;
        imag[index] /= size;
      }
    }
  }

  function sqrtHann(size) {
    const window = new Float32Array(size);
    for (let index = 0; index < size; index += 1) {
      window[index] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * index / size));
    }
    return window;
  }

  class TS3GtcrnRuntime {
    static async create({ modelUrl, metadataUrl, ort = globalThis.ort }) {
      if (!ort) throw new Error("onnxruntime-web is required");
      const metadata = await fetch(metadataUrl).then((response) => {
        if (!response.ok) throw new Error(`metadata download failed: ${response.status}`);
        return response.json();
      });
      if (metadata.nFft !== 1024 || metadata.hopLength !== 512 || metadata.outputChunkSamples !== 256) {
        throw new Error("model metadata does not match the TS3 streaming contract");
      }
      ort.env.wasm.numThreads = crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 4) : 1;
      ort.env.wasm.simd = true;
      const session = await ort.InferenceSession.create(modelUrl, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      return new TS3GtcrnRuntime(session, metadata, ort);
    }

    constructor(session, metadata, ort) {
      this.session = session;
      this.metadata = metadata;
      this.ort = ort;
      this.window = sqrtHann(metadata.windowLength);
      this.inputHistory = new Float32Array(metadata.windowLength);
      this.pendingInput = new Float32Array(0);
      this.overlap = new Float32Array(metadata.windowLength);
      this.outputQueue = [];
      const stateSize = metadata.stateShape.reduce((product, value) => product * value, 1);
      this.state1 = new ort.Tensor("float32", new Float32Array(stateSize), metadata.stateShape);
      this.state2 = new ort.Tensor("float32", new Float32Array(stateSize), metadata.stateShape);
    }

    async push(input) {
      if (!(input instanceof Float32Array) || input.length !== this.metadata.outputChunkSamples) {
        throw new Error(`push() requires exactly ${this.metadata.outputChunkSamples} Float32 samples`);
      }
      const merged = new Float32Array(this.pendingInput.length + input.length);
      merged.set(this.pendingInput);
      merged.set(input, this.pendingInput.length);
      this.pendingInput = merged;
      if (this.pendingInput.length >= this.metadata.hopLength) {
        const hop = this.pendingInput.slice(0, this.metadata.hopLength);
        this.pendingInput = this.pendingInput.slice(this.metadata.hopLength);
        await this.processHop(hop);
      }
      return this.outputQueue.shift() || new Float32Array(this.metadata.outputChunkSamples);
    }

    async processHop(hop) {
      const hopLength = this.metadata.hopLength;
      this.inputHistory.copyWithin(0, hopLength);
      this.inputHistory.set(hop, this.inputHistory.length - hopLength);
      const real = new Float32Array(this.metadata.nFft);
      const imag = new Float32Array(this.metadata.nFft);
      for (let index = 0; index < real.length; index += 1) real[index] = this.inputHistory[index] * this.window[index];
      fft(real, imag, false);
      const spectrum = new Float32Array(this.metadata.frequencies * 2);
      for (let frequency = 0; frequency < this.metadata.frequencies; frequency += 1) {
        spectrum[frequency * 2] = real[frequency];
        spectrum[frequency * 2 + 1] = imag[frequency];
      }
      const result = await this.session.run({
        spectrum: new this.ort.Tensor("float32", spectrum, [1, this.metadata.frequencies, 1, 2]),
        state_1: this.state1,
        state_2: this.state2,
      });
      this.state1 = result.next_state_1;
      this.state2 = result.next_state_2;
      const enhanced = result.enhanced_spectrum.data;
      real.fill(0);
      imag.fill(0);
      for (let frequency = 0; frequency < this.metadata.frequencies; frequency += 1) {
        real[frequency] = enhanced[frequency * 2];
        imag[frequency] = enhanced[frequency * 2 + 1];
      }
      for (let frequency = 1; frequency < this.metadata.frequencies - 1; frequency += 1) {
        real[this.metadata.nFft - frequency] = real[frequency];
        imag[this.metadata.nFft - frequency] = -imag[frequency];
      }
      fft(real, imag, true);
      for (let index = 0; index < real.length; index += 1) this.overlap[index] += real[index] * this.window[index];
      const output = this.overlap.slice(0, hopLength);
      this.overlap.copyWithin(0, hopLength);
      this.overlap.fill(0, this.overlap.length - hopLength);
      this.outputQueue.push(output.slice(0, 256), output.slice(256, 512));
    }

    reset() {
      this.inputHistory.fill(0);
      this.pendingInput = new Float32Array(0);
      this.overlap.fill(0);
      this.outputQueue.length = 0;
      this.state1.data.fill(0);
      this.state2.data.fill(0);
    }
  }

  globalThis.TS3GtcrnRuntime = TS3GtcrnRuntime;
  globalThis.TS3GtcrnDsp = { fft, sqrtHann };
})();
