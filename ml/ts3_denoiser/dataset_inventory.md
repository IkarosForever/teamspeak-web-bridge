# Keyboard and mouse training-data inventory

This inventory distinguishes verified source duration from weak-label or
unreviewed candidate duration.  Multi-channel recordings are counted by unique
timeline hours; channel-hours are reported separately and never added to corpus
duration.

## Isolated keyboard and mouse pool

| Source | Local path or manifest | Unique hours | Status |
| --- | --- | ---: | --- |
| SKAID | `D:\data\public\SKAID` | 6.088 | Verified long-form keyboard recordings; 52 files, 48 kHz stereo |
| FSD50K keyboard subset | `D:\data\manifests\fsd50k.jsonl` | 1.257 | Per-file labels and licenses retained; 414 clips |
| DNS AudioSet keyboard core | `D:\data\manifests\keyboard-mining\audioset_dns_keyboard_core.jsonl` | 1.242 | Weak AudioSet labels; acoustic review required |
| MS-SNSD typing subset | `D:\data\public\MS-SNSD` | 0.258 | Verified Typing files; useful as seed data |
| ESC-50 keyboard and mouse | `D:\data\manifests\esc50.jsonl` | 0.111 | 80 five-second seed clips, CC BY-NC |
| MISP no-speech timeline | `D:\data\manifests\keyboard-mining\misp_event_candidates_all.csv` | 15.951 | Candidate only; event classifier must retain keyboard/mouse and reject other noise |

The currently verified/weak-labelled pool is about 8.96 unique hours before
MISP.  Adding the unreviewed MISP no-speech pool gives about 24.91 candidate
hours.  This is not yet a claim of 24.91 usable keyboard/mouse hours.

The official MSU Typing Behavior archive is queued at
`D:\data\public\MSU-Typing\MSUTypingDatabase.tar.gz`.  It contains acoustic
recordings from 45 participants typing fixed and free text in multiple sessions
and is expected to become the second hours-scale continuous-keyboard source.
Its usable duration will be filled in only after extraction and audit.

## Real speech plus keyboard/mouse pool

| Source | Local path or manifest | Unique hours | Status |
| --- | --- | ---: | --- |
| MISP speech timeline | `D:\data\manifests\keyboard-mining\misp_event_candidates_all.csv` | 102.434 | Real meeting speech; keyboard/click overlap must be detected per interval |
| DNS AudioSet speech plus input | `D:\data\manifests\keyboard-mining\audioset_dns_speech_keyboard.jsonl` | 0.089 | Weak labels; review required |
| Microsoft MISC | `D:\data\public\MISC\MISC_Public_Release.zip` | More than 15 hours in the source description | Real information-seeking conversations with recorded computer use; audible key/mouse overlap must be measured after extraction |

MISC is the primary source for the requested 10-20 hours of natural speech plus
computer interaction.  MISP is the fallback and diversity source.  The final
accepted duration will count only intervals where an event detector or manual
review confirms keyboard or mouse overlap.

## Downloads and processing

BITS downloads continue in the background.  The low-priority finalizer is
`finalize_dataset_downloads.ps1`; it waits for active model training to finish,
then extracts completed archives.  Its logs are stored in
`D:\data\logs\dataset-downloads`.

MISP manifests are produced by `build_misp_event_manifest.py`.  The selected
range-download plan is `D:\data\manifests\keyboard-mining\misp_meeting_plan.json`.
The plan contains 23.128 mixed meeting hours and 5.007 unique no-speech hours
across 15 sessions (40.053 channel-hours), requiring about 28.7 GiB compressed.

The matched near-field plan is
`D:\data\manifests\keyboard-mining\misp_paired_training_plan.json`.  It pairs
the same 15 far-field sessions with 81 synchronized F8N headset recordings,
requiring about 8.62 GiB compressed.  The complete MISP development CSOBx3,
F8N, and transcription archives are kept separate under
`D:\data\public\MISP-Meeting\dev` for validation.  Download state is written
to `D:\data\public\MISP-Meeting\misp_bundle_status.json`, and logs are under
`D:\data\logs\misp-download`.
