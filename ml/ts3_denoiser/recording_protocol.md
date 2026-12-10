# First-party recording protocol

## Format

- Record mono 48 kHz, 24-bit PCM WAV where possible.
- Leave microphone AGC, browser suppression and vendor enhancement disabled.
- Adjust gain so the loudest expected event remains below -3 dBFS.
- Record 10 seconds of room tone at the beginning of every setup.
- Record device and room metadata in a CSV using a stable setup identifier.

Suggested metadata columns:

```text
file,role,category,split,speaker,language,microphone,mic_gain,keyboard,switch,mouse,surface,distance_cm,position,force,room,tags
```

## Isolated keyboard

For every keyboard/setup combination, record separate passes for letters,
numbers, space, enter, backspace, shift/control/alt, arrows, numpad and held
keys. Cover single slow presses, normal typing, bursts, continuous fast typing,
random sequences, light force and heavy force. Change front/back/side microphone
positions, distance, desk mat, bare desk and microphone stand coupling.

## Isolated mouse

Record left/right/single/double/rapid clicks, side buttons, wheel rotation, wheel
press, dragging, lifting/placing and accidental desk contact. Repeat with cloth
and hard pads, light/heavy actuation and several distances.

## Combined operation

Record real simultaneous keyboard and mouse operation. Include continuous typing
with occasional clicks, rapid clicks over key bursts, wheel movement while keys
are held and normal gaming/navigation patterns. These recordings capture desk
vibration that synthetic addition cannot reproduce.

## Clean speech and difficult negatives

Read `recording_prompts_zh_en.txt` at multiple levels and rates. Also record
ordinary spontaneous conversation. Keep plosives, sibilants, breaths, laughter,
coughs, throat clearing and mouth sounds in the clean target.

## Real paired sessions

For a smaller, high-value paired set, record the microphone and a close-talk
reference microphone simultaneously. Keep a common clock or clap alignment.
The normal microphone captures speech plus devices; the close-talk channel is
the approximate clean target. Do not use independently started recordings as
paired labels unless drift is measured and corrected.

## Test split

Reserve entire speakers, keyboards, mice, microphones and rooms. The final test
set should include live TS3 use and must never be used for threshold tuning or
training. Evaluate consonant loss separately from average noise suppression.
