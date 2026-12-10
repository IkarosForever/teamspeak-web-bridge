(function initializeGtcrnBrowserRuntime(global) {
  "use strict";

  const ASSET_BASE = "/assets/gtcrn/";
  const INPUT_SAMPLE_RATE = 48000;
  const PROCESSOR_SAMPLES = 1024;
  const MODEL_OUTPUT_SAMPLES = 256;
  const MODEL_DELAY_SAMPLES = 768;
  const ASYNC_BUFFER_SAMPLES = 2048;
  const WET_MIX_LEVELS = [0.35, 0.55, 0.75, 1];
  let runtimePromise = null;

  function appendSamples(existing, next) {
    const merged = new Float32Array(existing.length + next.length);
    merged.set(existing);
    merged.set(next, existing.length);
    return merged;
  }

  function loadScript(source) {
    const existing = document.querySelector(`script[data-gtcrn-source="${source}"]`);
    if (existing) {
      if (existing.dataset.loaded === "true") return Promise.resolve();
      return new Promise((resolve, reject) => {
        existing.addEventListener("load", resolve, { once: true });
        existing.addEventListener("error", reject, { once: true });
      });
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = source;
      script.async = true;
      script.dataset.gtcrnSource = source;
      script.addEventListener("load", () => {
        script.dataset.loaded = "true";
        resolve();
      }, { once: true });
      script.addEventListener("error", () => reject(new Error(`Unable to load ${source}`)), { once: true });
      document.head.append(script);
    });
  }

  function loadRuntime() {
    if (runtimePromise) return runtimePromise;
    runtimePromise = (async () => {
      if (!global.crossOriginIsolated || typeof global.SharedArrayBuffer === "undefined") {
        throw new Error("自研模型需要 HTTPS（或 localhost）和跨源隔离。");
      }
      await loadScript(`${ASSET_BASE}ort.wasm.min.js`);
      if (!global.ort) throw new Error("ONNX Runtime Web did not initialize.");
      global.ort.env.wasm.numThreads = Math.min(global.navigator.hardwareConcurrency || 1, 4);
      global.ort.env.wasm.simd = true;
      global.ort.env.wasm.wasmPaths = {
        mjs: `${ASSET_BASE}ort-wasm-simd-threaded.mjs`,
        wasm: `${ASSET_BASE}ort-wasm-simd-threaded.wasm`,
      };
      await loadScript("/gtcrn-engine.js");
      if (!global.TS3GtcrnRuntime) throw new Error("自研模型流式引擎未能初始化。");
      return global.TS3GtcrnRuntime.create({
        modelUrl: `${ASSET_BASE}ts3_gtcrn_stream.onnx`,
        metadataUrl: `${ASSET_BASE}ts3_gtcrn_stream.json`,
        ort: global.ort,
      });
    })().catch((error) => {
      runtimePromise = null;
      throw error;
    });
    return runtimePromise;
  }

  async function createProcessor(audioContext, level) {
    if (Math.abs(audioContext.sampleRate - INPUT_SAMPLE_RATE) > 1) {
      throw new Error(`自研模型需要 48 kHz 浏览器音频上下文，当前为 ${audioContext.sampleRate} Hz。`);
    }
    const runtime = await loadRuntime();
    runtime.reset();

    let intensity = Math.max(0, Math.min(3, Number(level || 0)));
    let wetMix = WET_MIX_LEVELS[intensity];
    let pendingOutput = new Float32Array(ASYNC_BUFFER_SAMPLES);
    let pendingDryOutput = new Float32Array(ASYNC_BUFFER_SAMPLES + MODEL_DELAY_SAMPLES);
    let processing = Promise.resolve();
    let disposed = false;
    let processingError = null;
    const node = audioContext.createScriptProcessor(PROCESSOR_SAMPLES, 1, 1);

    node.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0).slice();
      const output = event.outputBuffer.getChannelData(0);
      pendingDryOutput = appendSamples(pendingDryOutput, input);
      processing = processing.then(async () => {
        if (disposed) return;
        const enhanced = new Float32Array(input.length);
        for (let offset = 0; offset < input.length; offset += MODEL_OUTPUT_SAMPLES) {
          const chunk = input.slice(offset, offset + MODEL_OUTPUT_SAMPLES);
          enhanced.set(await runtime.push(chunk), offset);
        }
        pendingOutput = appendSamples(pendingOutput, enhanced);
      }).catch((error) => {
        processingError = error;
        console.error("[自研模型] 流式推理失败", error);
      });

      output.fill(0);
      const enhancedCount = Math.min(output.length, pendingOutput.length);
      const dryCount = Math.min(output.length, pendingDryOutput.length);
      for (let index = 0; index < output.length; index += 1) {
        const enhancedSample = index < enhancedCount ? pendingOutput[index] : 0;
        const drySample = index < dryCount ? pendingDryOutput[index] : 0;
        output[index] = drySample * (1 - wetMix) + enhancedSample * wetMix;
      }
      pendingOutput = pendingOutput.slice(enhancedCount);
      pendingDryOutput = pendingDryOutput.slice(dryCount);
      if (processingError) {
        output.set(input.subarray(0, output.length));
        processingError = null;
      }
    };

    return {
      kind: "gtcrn",
      node,
      setLevel(nextLevel) {
        intensity = Math.max(0, Math.min(3, Number(nextLevel || 0)));
        wetMix = WET_MIX_LEVELS[intensity];
      },
      dispose() {
        disposed = true;
        node.onaudioprocess = null;
        try { node.disconnect(); } catch {}
        runtime.reset();
      },
    };
  }

  global.TeamSpeakGtcrn = { loadRuntime, createProcessor };
})(window);
