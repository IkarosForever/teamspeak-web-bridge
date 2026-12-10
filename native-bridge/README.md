# TeamSpeak Web Native Bridge

This directory is the Rust `bridge.exe` project.

Current status:

- Implements the same JSON Lines stdio protocol used by the Node web server.
- Can be compiled as a native process after Rust is installed.
- Can run in loopback mode to validate browser playback without TS3.
- Can connect to TeamSpeak through `tsclientlib` and receive TS3 audio.
- Browser microphone forwarding through `tsclientlib` C2S packets is blocked by
  default because it can crash official TS3 clients.
- Can optionally play browser microphone audio to a Windows output device for a
  virtual-audio-cable plus official TS3 desktop client setup.

If the web app works with `BRIDGE_DIAGNOSTIC_LOOPBACK=1`, the browser and Node
audio path is healthy. Use `BRIDGE_TS3_SEND_AUDIO=0` for normal deployment so
the bridge only forwards TS3 audio to the browser.

## Build

Install Rust on a build machine, then:

```powershell
npm run check:native-bridge
cd native-bridge
cargo build --release
```

The binary will be:

```text
native-bridge\target\release\teamspeak-web-native-bridge.exe
```

## Use With The Web App

```env
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=bin\teamspeak-web-native-bridge.exe --host {host} --port {serverPort} --nickname "{nickname}" --channel {channelId} --channel-name "{channelName}" --server-password "{serverPassword}" --channel-password "{channelPassword}"
TS3_BRIDGE_JOIN_CHECK=1
BRIDGE_TS3_SEND_AUDIO=0
```

Keep `BRIDGE_TS3_SEND_AUDIO=0`. The current `tsclientlib` client-to-server
audio path is unsafe with official TS3 clients: even Opus silence frames can
crash them.

## Experimental Music-Bot-Style Sender

TS3 music bots are not using a separate server feature. They join as headless
TS3 clients, convert audio to 48000 Hz PCM, encode it as Opus, then send normal
TS3 voice packets. This bridge now has an isolated test mode that follows that
shape more closely than the earlier raw/silence experiments:

```env
BRIDGE_TS3_SEND_AUDIO=bot-transcode
BRIDGE_ENABLE_TS3_BOT_MODE=1
BRIDGE_TS3_BOT_CODEC=voice
BRIDGE_TS3_BOT_STARTUP_MUTE_MS=1500
BRIDGE_TS3_BOT_IDLE_END_MS=900
BRIDGE_TS3_BOT_VAD_THRESHOLD=0.003
BRIDGE_BROWSER_AUDIO_OUTPUT=0
```

Use `voice` for a normal Opus Voice TS3 channel. Only use `music` if the target
channel codec is Opus Music. The bridge refuses to send when the channel codec
does not match the selected bot codec.

`BRIDGE_TS3_BOT_STARTUP_MUTE_MS` prevents the bridge from sending browser audio
immediately after joining a busy channel. `BRIDGE_TS3_BOT_IDLE_END_MS` is
clamped to at least 700 ms to avoid rapidly opening and closing TS3 voice
streams.

This mode is still experimental. Test it in a private channel with one official
TS3 client first. If it still crashes official clients, the remaining work is to
replace the `tsclientlib` sender with a TSLib/TS3AudioBot-style client stack,
not to change the browser or WebRTC side.

## Browser Microphone Output Device Route

Use this for browser -> TS3 speech with official TS3 clients:

```text
browser microphone
  -> native bridge
  -> Windows virtual output device
  -> official TeamSpeak 3 desktop client capture device
  -> TS3 server
```

Example `.env` values:

```env
BRIDGE_TS3_SEND_AUDIO=0
BRIDGE_BROWSER_AUDIO_OUTPUT=1
BRIDGE_AUDIO_OUTPUT_DEVICE=CABLE Input
```

`BRIDGE_AUDIO_OUTPUT_DEVICE` is matched as a substring against Windows output
device names. The output device must use 48000 Hz. In the TeamSpeak 3 desktop
client, set the capture device to the recording side of the same virtual audio
cable.

## Loopback Test

```powershell
set BRIDGE_DIAGNOSTIC_LOOPBACK=1
teamspeak-web-native-bridge.exe --host 127.0.0.1 --port 9987 --nickname WebBridge --channel 1
```

When the Node web server sends `browserRtp`, the bridge echoes it back as
`ts3Opus`.

## TS3 Client Layer

Library: ReSpeak `tsclientlib`.

Useful upstream examples:

- `tsclientlib/examples/simple.rs` connects a client.
- `tsclientlib/examples/audio.rs` sends microphone audio and receives channel audio.
- `tsclientlib/examples/audio_utils/audio_to_ts.rs` shows Opus frames being wrapped as TeamSpeak `OutAudio`.
- `tsclientlib/examples/audio_utils/ts_to_audio.rs` shows received TeamSpeak audio packets being decoded for playback.
