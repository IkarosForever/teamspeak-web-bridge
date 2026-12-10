# TS3 denoiser data sources

Only data whose license is compatible with the intended model distribution
should be admitted to the training manifest. Keep the original license and
attribution files beside every downloaded corpus.

## Phase-one corpora

| Role | Dataset | Use | License notes |
| --- | --- | --- | --- |
| Clean/noise/RIR | Microsoft DNS Challenge | Primary broad speech, noise and RIR source; reuse its downloader and synthesis references | Repository code is MIT. Individual corpora retain their own licenses. The full DNS5 download is about 1 TB unpacked, so start with a selected subset. |
| Keyboard/mouse seed data | ESC-50 | Initial keyboard typing and mouse click examples only | CC BY-NC. Do not use for a commercial model. It has only 40 clips per class and cannot replace first-party recordings. |
| General event noise | FSD50K | Optional broad noise and keyboard/mouse candidates | Dataset curation is CC BY, but clips have per-file CC0, CC BY, CC BY-NC or Sampling+ terms. Filter per clip. |
| Desktop event seeds | DCASE 2013 Office Live | Isolated keyboard/mouse events and short office scenes | CC BY 4.0. Useful for event diversity, not enough hours by itself. |
| Mouse-click seed data | ETH Acoustic Event Dataset | 96 mouse-click recordings totaling 14.6 minutes, plus confusable event classes | Citation requested by the authors. Use as event-classifier and hard-negative seed data, not as an hours-scale corpus. |
| Long-form keyboard audio | SKAID | Synchronized naturalistic typing recordings and keystroke logs | CC BY 4.0. Useful for long-form keyboard diversity, but still much smaller than the requested total. |
| Continuous keyboard audio | MSU Typing Behavior Dataset | Acoustic recordings from 45 participants typing fixed and free text across multiple sessions | Non-commercial research use with citation required. The official archive is about 20.3 GB compressed. |
| Real speech plus computer use | Microsoft MISC | More than 15 hours of paired human conversations with synchronized computer-use recordings | Download is public. Review the license bundled with the release before model distribution. |
| Real meeting candidates | MISP-Meeting | 125 hours of real meetings whose far-field recordings include keyboard typing, clicking and fan noise | The iFLYTEK corpus page exposes direct licensed downloads. Preserve its non-commercial dataset license and attribution. |
| Weak keyboard candidates | AudioSet labels mapped to DNS noise | Mine locally downloaded DNS AudioSet segments by label without fetching YouTube again | Weak labels require review. Source audio remains subject to original source terms. |

Primary links:

- https://github.com/microsoft/DNS-Challenge
- https://github.com/karolpiczak/ESC-50
- https://zenodo.org/records/4060432
- https://dcase.community/challenge2013/task-sound-event-detection
- https://data.vision.ee.ethz.ch/cvl/ae_dataset/
- https://zenodo.org/records/17282184
- https://cvlab.cse.msu.edu/typing-behavior-dataset.html
- https://www.microsoft.com/en-us/download/details.aspx?id=55594
- https://challenge.xfyun.cn/misp_dataset
- https://research.google.com/audioset/dataset/typing.html

DNS itself references multiple clean/noise/RIR corpora with independent terms.
The manifest therefore marks DNS records as `DNS-ORIGINAL-TERMS-REVIEW` until
the selected sub-corpus license is filled in. FSD50K clips carrying protected
human labels are excluded from the noise pool so that coughs, laughter,
breathing and speech are not accidentally trained toward silence.

## First-party keyboard and mouse recordings

Public event datasets are too small and too weakly matched to a desktop gaming
setup. Record at least 20-40 hours of isolated keyboard/mouse audio and 10-20
hours of real speech-plus-input-device sessions. Keep device, switch, surface,
microphone, distance, position, force and room identifiers in the manifest.

The public sources above are a candidate pool, not a claim of verified usable
hours. AudioSet has only about 5.8 hours under its broad `Typing` label and the
specialized keystroke datasets are generally much smaller. Count hours only
after label review, speech rejection, duplicate removal and train/test source
separation. MISC can cover the requested real-scene duration only if its audio
inspection confirms enough audible keyboard/mouse activity. MISP-Meeting is the
fallback source when MISC overlap is insufficient.

Use lossless mono WAV. Record at 48 kHz or a higher integer-compatible rate,
avoid clipping, and keep a calibration utterance for each microphone setup.
Put these recordings under folders whose names contain `keyboard`, `mouse`,
`keyboard_mouse`, `clean`, `background`, `handling`, or `rir`; the manifest
builder maps these names to training roles.

## Split policy

- Split by speaker, room, keyboard, mouse and microphone, not by random clip.
- Keep at least 10% of devices and speakers completely unseen for validation.
- Keep the real TS3 test recordings outside the training manifest.
- Do not use the same long recording in more than one split after slicing.
- Mark difficult speech with tags such as `plosive`, `sibilant`, `cough`,
  `laugh`, `breath`, and `throat_clear`; these remain clean targets.
