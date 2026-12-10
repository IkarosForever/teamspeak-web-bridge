# TS3 48 kHz streaming denoiser

This directory is a reproducible training and export project for a lightweight,
GTCRN-inspired, single-channel speech enhancement model. It is separate from
the production web client until a fully trained model passes listening and
browser real-time tests.

The architecture is based on the ideas and MIT-licensed implementation in the
official GTCRN repository: https://github.com/Xiaobin-Rong/gtcrn

## Normalized streaming contract

The requested `window=1024`, `FFT=512` combination is not a valid conventional
STFT because the FFT cannot contain a longer analysis window. This project uses:

- 48,000 Hz mono Float32 PCM
- `n_fft=1024`, `window_length=1024`
- periodic sqrt-Hann analysis and synthesis windows
- `hop_length=512`
- no future frames/lookahead
- one ONNX spectral inference per 512 samples
- browser output split into two consecutive 256-sample Float32 chunks

This keeps the requested 1024-sample window and 512-sample hop while making the
256-sample browser interface exact. The initial overlap/add pipeline contributes
one hop of buffering.

## Phase-one public data

The first training phase is intentionally limited to Microsoft DNS Challenge,
FSD50K and ESC-50. DNS supplies clean speech, broad noise and RIRs. FSD50K and
ESC-50 are noise sources, not clean targets. Public keyboard/mouse material is
only a seed; the planned 20-40 hours of isolated device noise and 10-20 hours
of real simultaneous speech/device recordings remain required for the final
fine-tune.

Download the small repositories and FSD50K metadata first:

```powershell
python fetch_public_data.py --esc50 --dns-tools --fsd50k
```

Add `--fsd50k-audio` only when at least 25 GB of download space and roughly
50 GB of working space are available. FSD50K audio is a split ZIP and must be
extracted with 7-Zip after all parts finish. The DNS repository is only the
official tooling; choose the required DNS clean/noise/RIR archives using its
download scripts instead of accidentally pulling the full roughly 1 TB
unpacked corpus.

Build source-aware manifests:

```powershell
python public_corpora.py esc50 data\public\ESC-50 --output data\esc50.jsonl
python public_corpora.py fsd50k data\public\FSD50K --output data\fsd50k.jsonl
python public_corpora.py dns `
  --clean D:\DNS\clean_fullband `
  --noise D:\DNS\noise_fullband `
  --rir D:\DNS\impulse_responses `
  --output data\dns.jsonl
python public_corpora.py merge data\dns.jsonl data\fsd50k.jsonl data\esc50.jsonl `
  --output data\manifest.jsonl
python public_corpora.py audit data\manifest.jsonl
```

For the non-interactive quality subset used by this project (read speech,
VCTK, emotional speech, all DNS5 noise and RIR), download and extract directly
to a large data drive with:

```powershell
python fetch_dns_data.py `
  --dns-tools D:\data\public\DNS-Challenge `
  --root D:\data\public\DNS5-quality `
  --workers 4
```

Successfully extracted archives are deleted by default to control disk use.
Pass `--keep-archives` only when duplicate archive and extracted storage is
intentional.

FSD50K defaults to keyboard/mouse candidates only and filters clips labeled as
speech, voice, laughter, cough, breathing and related protected human sounds.
Use `--include-background` only after reviewing the much larger weak-labeled
noise pool. Every FSD50K record keeps its original per-clip license.

## Data layout

The JSONL manifest contains one object per source file. Required fields are
`path`, `role`, `category`, `split`, `source`, and `license`. Roles are `clean`,
`noise`, and `rir`. See [data_sources.md](data_sources.md).

For owned recordings or another carefully reviewed directory, the generic
builder remains available:

```powershell
python build_manifest.py D:\audio\clean D:\audio\noise D:\audio\rir `
  --output data\manifest.jsonl --source first-party --license proprietary-owned
```

Review every `REVIEW_REQUIRED` license before training. For FSD50K, filter the
manifest using its per-clip license metadata; do not assume one license applies
to all clips.

The dynamic mixer handles keyboard and mouse as impulsive events. Short clips
are placed at irregular intervals with randomized gain instead of being tiled
periodically. Their level is sampled by peak ratio against speech; continuous
noise continues to use RMS SNR. A second independent noise source is mixed in
30% of examples.

Repeatedly resampling 44.1 kHz ESC-50/FSD50K clips during every epoch wastes
CPU. Materialize those small manifests once as 48 kHz mono WAV:

```powershell
python materialize_manifest.py data\esc50.jsonl `
  --output-root D:\data\processed `
  --output-manifest data\esc50-48k.jsonl
python materialize_manifest.py data\fsd50k.jsonl `
  --output-root D:\data\processed `
  --output-manifest data\fsd50k-48k.jsonl
```

## Environment

Use a dedicated Python environment on the training computer, not Windows Server
2012 R2:

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install --upgrade pip
.\.venv\Scripts\python -m pip install -r requirements.txt
```

For an NVIDIA training build, install the PyTorch wheel matching the installed
driver from https://pytorch.org/get-started/locally/ before installing the
remaining requirements.

## Smoke test

The generated tones and clicks only test plumbing; they must never be shipped
as a trained denoiser:

```powershell
python make_smoke_data.py
python -m unittest -v test_pipeline.py
python train.py --smoke
python export_onnx.py artifacts\checkpoints\ts3_gtcrn_epoch_001.pt
python verify_streaming.py artifacts\checkpoints\ts3_gtcrn_epoch_001.pt artifacts\ts3_gtcrn_stream.onnx
python evaluate.py artifacts\checkpoints\ts3_gtcrn_epoch_001.pt --samples 8
node browser\verify-dsp.js
cd browser
npm install
npm run verify:wasm
```

## Full training

```powershell
python train.py
python export_onnx.py artifacts\checkpoints\ts3_gtcrn_best.pt
python evaluate.py artifacts\checkpoints\ts3_gtcrn_best.pt --samples 500
```

Start with the DNS clean/noise/RIR data and multilingual clean speech, then
fine-tune with first-party keyboard/mouse recordings. A practical first pass is
500-1,000 hours of broad mixtures plus at least 20-40 hours of isolated device
noise and 10-20 hours of real simultaneous TS3-style activity. Keep device,
speaker, room and microphone-disjoint validation and test sets.

## Browser deployment

`browser/ts3-gtcrn-runtime.js` uses ONNX Runtime Web's WASM execution provider,
maintains recurrent state, performs causal STFT/overlap-add, and always returns
256 samples. Copy only a validated ONNX model, its JSON metadata, the runtime,
and the ONNX Runtime Web WASM assets into `public/assets` after evaluation.

Do not connect an untrained or smoke-test checkpoint to the TeamSpeak bridge.
