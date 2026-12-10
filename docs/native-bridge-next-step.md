# Native Bridge Next Step

`BRIDGE_DIAGNOSTIC_LOOPBACK=1` proves that these parts are working:

- Browser microphone permission and capture.
- Browser WebRTC offer/answer signaling.
- Node.js receiving browser Opus RTP packets.
- One bridge process per web user.
- Bridge stdout audio returning to browser playback through `ts3Opus`.

The real TeamSpeak receive path now works: the native bridge joins the TS3
server as a normal client, receives TS3 channel audio, and forwards it to the
browser.

The direct browser -> TS3 path through `tsclientlib` C2S audio is not safe for
official TS3 clients. Testing showed that even generated Opus silence frames can
crash official clients. Keep that path disabled.

## Target Data Flow

```text
browser microphone
  -> WebRTC Opus RTP
  -> Node process adapter
  -> native bridge stdin browserRtp
  -> native bridge decodes Opus
  -> Windows virtual output device
  -> official TeamSpeak 3 desktop client capture device
  -> TS3 server/channel

TS3 server/channel
  -> TS3 client library receives S2C audio
  -> native bridge stdout ts3Opus
  -> Node outbound WebRTC track
  -> browser playback
```

## Current TeamSpeak Library

Use ReSpeak `tsclientlib`: https://github.com/ReSpeak/tsclientlib

Useful upstream examples checked for this project:

- `tsclientlib/examples/simple.rs` connects a normal TeamSpeak client.
- `tsclientlib/examples/audio.rs` shows `Connection::build(...).connect()`,
  waiting for `StreamItem::BookEvents`, receiving `StreamItem::Audio`, and
  calling `con.send_audio(packet)`.
- `tsclientlib/examples/audio_utils/audio_to_ts.rs` shows Opus frames wrapped
  as `AudioData::C2S` and `OutAudio::new(...)`.
- `tsclientlib/examples/audio_utils/ts_to_audio.rs` shows incoming TeamSpeak
  audio handling.

Do not use `AudioData::C2S` for live browser -> TS3 speech with official TS3
clients. That path remains behind a developer-only unsafe gate because it can
crash official clients.

For TS3-to-browser playback, the bridge should extract incoming Opus data from
`AudioData::S2C` or `AudioData::S2CWhisper` and emit:

```json
{"type":"ts3Opus","payload":"...base64 opus payload..."}
```

Node will assign RTP sequence numbers and timestamps if the bridge omits them.

## Build Check

Run this from the web project root:

```powershell
npm run check:native-bridge
```

If Rust is installed, build the native bridge:

```powershell
cd native-bridge
cargo build --release
```

The native bridge executable path is:

```text
native-bridge\target\release\teamspeak-web-native-bridge.exe
```

## Runtime Config After The Real Bridge Exists

Keep loopback disabled:

```env
BRIDGE_DIAGNOSTIC_LOOPBACK=0
BRIDGE_TS3_SEND_AUDIO=0
BRIDGE_BROWSER_AUDIO_OUTPUT=1
BRIDGE_AUDIO_OUTPUT_DEVICE=CABLE Input
```

Then configure the real bridge command:

```env
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=bin\teamspeak-web-native-bridge.exe --host {host} --port {serverPort} --nickname "{nickname}" --channel {channelId} --channel-name "{channelName}" --server-password "{serverPassword}" --channel-password "{channelPassword}"
TS3_BRIDGE_JOIN_CHECK=1
TS3_BRIDGE_DEFAULT_CHANNEL_ID=1
TS3_BRIDGE_DEFAULT_CHANNEL_NAME=保安室
```

`BRIDGE_AUDIO_OUTPUT_DEVICE` is a substring match against Windows output device
names. Use the playback side of a virtual audio cable, set that device to
48000 Hz, then set the official TeamSpeak 3 desktop client's capture device to
the recording side of the same cable.

`BRIDGE_TS3_SEND_AUDIO=0` is the normal and only safe setting. It allows
TS3 -> browser audio without sending browser microphone packets into TS3.
Testing showed that the current `tsclientlib` client-to-server audio path is
unsafe with official TS3 clients: even valid 20 ms Opus Voice silence frames can
crash them. Do not use this path for browser -> TS3 speech on a live server.

The current safe browser -> TS3 implementation is the controlled
audio-device bridge. A future lower-friction implementation would need a sender
path that is compatible with official TS3 clients without synthetic
`AudioData::C2S` packets.

## Known Limitations

- One web user still maps to one bridge client.
- The safe browser -> TS3 route needs a virtual audio cable and an official TS3
  desktop client on the server.
- Multiple web users need either one isolated virtual cable plus one TS3 desktop
  client per user, or a different official-compatible native sender.
- Multiple simultaneous TS3 speakers need either audio mixing in the native
  bridge or separate browser playback tracks per speaker.
- This native bridge is independent from ServerQuery. ServerQuery is still used
  only by the web UI to list channels/users and verify that the bridge client
  joined.
