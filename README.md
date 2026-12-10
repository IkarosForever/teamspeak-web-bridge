# TeamSpeak 3 Web Interface

This project is a TeamSpeak 3 styled web interface backed by the TS3 ServerQuery API.

It can:

- Render a TS3-like desktop layout in the browser.
- Connect to your TS3 ServerQuery port.
- Show server info, channel tree, and online users.
- Refresh live state through a WebSocket connection.
- Send basic server/channel/user text messages through ServerQuery.

It cannot make the browser speak TS3 voice directly. TS3 voice uses the native TS3 client protocol over UDP, so web voice needs a separate bridge such as WebRTC-to-TS3 via the official SDK or a native bot process.

## Windows Server 2012 R2 Target

This project is pinned for Windows Server 2012 R2 compatibility with Node.js 18.x.

- Use Node.js `18.18.0` or newer in the `18.x` line.
- Do not use Node.js 20/22/24 on Windows Server 2012 R2.
- Keep `package-lock.json`; deploy with `npm ci` so transitive WebRTC dependencies stay pinned.
- Run `npm run check:runtime` after installation.

Windows Server 2012 R2 and Node.js 18 are both outside current vendor security support windows. The project target here is runtime compatibility for your server, not vendor security support.

## Custom Browser Denoiser Training

The reproducible 48 kHz streaming GTCRN training, ONNX export and browser WASM
verification project lives in `ml/ts3_denoiser`. The standalone transfer bundle
is `ts3-denoiser-training-kit.zip`. It supports source-aware manifests for
Microsoft DNS Challenge, FSD50K and ESC-50; read `ml/ts3_denoiser/README.md`
before downloading the large corpora. Smoke-test checkpoints validate plumbing
only and are never copied into the production web client.

## Full Voice Bridge Mode

The app now has the server-side structure for full mode:

```text
one web user
  -> one WebRTC media session
  -> one bridge session
  -> one external/native TS3 client adapter
  -> normal TeamSpeak 3 server
```

By default `VOICE_BRIDGE_ADAPTER=mock`. This validates browser microphone capture, WebRTC signaling, one bridge session per web user, and server-side RTP packet reception. It does not join the real TeamSpeak voice channel yet.

For the next diagnostic step, set:

```env
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=
```

With an empty `TS3_BRIDGE_COMMAND`, the app starts the bundled diagnostic bridge process at `scripts/bridge-process.js`. This proves that one web user creates one independent bridge process and that browser RTP reaches the process. It is still not a real TS3 voice client.

The bridge process protocol is documented in `docs/bridge-protocol.md`. The app
now supports both directions:

```text
browser microphone -> WebRTC -> Node -> bridge stdin
bridge stdout -> Node -> WebRTC -> browser playback
```

For a playback-only diagnostic loopback, set:

```env
BRIDGE_DIAGNOSTIC_LOOPBACK=1
```

Do not leave loopback enabled for normal testing, because it can make users hear
their own microphone back.

To connect real TeamSpeak voice, provide a native TS3 bridge process and set:

```powershell
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=bin\teamspeak-web-native-bridge.exe --host {host} --port {serverPort} --nickname "{nickname}" --channel {channelId} --channel-name "{channelName}" --server-password "{serverPassword}" --channel-password "{channelPassword}"
TS3_BRIDGE_JOIN_CHECK=1
```

When `TS3_BRIDGE_COMMAND` is not empty, the app checks ServerQuery after the
process starts. It looks for a normal TS3 client with the bridge nickname in the
selected channel:

- `ts3-client-joined`: the native bridge process really joined the TS3 server.
- `ts3-client-not-found`: the process started, but no matching TS3 client was seen.

This check does not run for the bundled diagnostic bridge, because that bridge
only receives browser RTP and is not a real TS3 client.

You can run the same check manually:

```powershell
npm run check:bridge-join -- --nickname WebBridge --channel 1 --timeoutMs 15000
```

The process adapter starts one process per web user. After the web client
connects and receives the channel tree, voice starts automatically in the
configured default channel. Closing the page or disconnecting the WebSocket
stops the matching bridge process. Start/stop is serialized per browser tab, so
rapid reconnects cannot leave multiple active bridge processes for the same tab.

```env
TS3_BRIDGE_STOP_GRACE_MS=2500
VOICE_BRIDGE_RESTART_COOLDOWN_MS=3500
VOICE_BRIDGE_FAILED_COOLDOWN_MS=5000
VOICE_BRIDGE_BANNED_COOLDOWN_MS=60000
```

If the native TS3 bridge is rejected with `ConnectFailedBanned`, the web server
cleans up the failed voice session and blocks new starts for
`VOICE_BRIDGE_BANNED_COOLDOWN_MS`. Increase these values if your TS3 server has
stricter anti-flood settings.

It writes browser RTP packets to the process stdin as JSON lines:

```json
{"type":"browserRtp","sequenceNumber":1,"timestamp":123,"marker":false,"payloadType":111,"payload":"...base64..."}
```

The process also receives these environment variables: `BRIDGE_SESSION_ID`,
`BRIDGE_NICKNAME`, `BRIDGE_CHANNEL_ID`, `BRIDGE_TS3_HOST`,
`BRIDGE_TS3_QUERY_PORT`, `BRIDGE_TS3_SERVER_PORT`,
`BRIDGE_TS3_QUERY_USERNAME`, and `BRIDGE_TS3_QUERY_PASSWORD`.

That external process is responsible for translating audio to/from a real TS3 client connection.

You can test the bundled bridge process without a browser:

```powershell
npm run test:bridge
npm run test:bridge-join
npm run test:bridge-audio
npm run test:bridge-loopback
npm run test:native-loopback
npm run check:native-bridge
```

The `native-bridge` directory contains the Rust bridge process. It can join a
TS3 server as a normal client and forward TS3 Opus audio back to the browser.
Incoming speakers are decoded through independent jitter queues, mixed into a
single 20 ms frame, limited, and encoded as one continuous browser Opus stream.
This keeps the WebRTC output at 50 packets per second even when several TS3
users speak at the same time.
Browser microphone forwarding through the `tsclientlib` client-to-server audio
path is disabled by default because it can crash official TS3 clients.

Safety note: browser microphone forwarding to TS3 is guarded by
`BRIDGE_TS3_SEND_AUDIO`. Keep it at `0` for all normal deployments. The current
`tsclientlib` C2S audio path is not safe with official TS3 clients: even Opus
silence frames can crash them. This build supports stable TS3 -> browser audio;
browser -> TS3 audio should use the Windows audio-device route below.

### Experimental Music-Bot-Style TS3 Sender

Music bots work as headless TS3 clients: 48000 Hz PCM is encoded to Opus and
sent as normal TS3 voice packets. This build includes an isolated test mode for
that path. It keeps the default deployment safe and only enables browser -> TS3
audio when all of these are set:

```env
BRIDGE_TS3_SEND_AUDIO=bot-transcode
BRIDGE_ENABLE_TS3_BOT_MODE=1
BRIDGE_TS3_BOT_CODEC=voice
BRIDGE_TS3_BOT_STARTUP_MUTE_MS=1500
BRIDGE_TS3_BOT_IDLE_END_MS=0
BRIDGE_TS3_BOT_VAD_THRESHOLD=0.003
BRIDGE_BROWSER_AUDIO_OUTPUT=0
```

Use `voice` for your current normal voice channel. Use `music` only if the TS3
channel codec is Opus Music. If the channel codec does not match, the bridge
will refuse to send audio.

The startup mute keeps the web bridge silent for the first 1.5 seconds after it
joins the channel. This avoids sending synthetic TS3 voice packets while
official TS3 clients are still processing the new client. The idle timeout is
clamped to at least 700 ms to avoid rapid voice-stream open/close cycles.

Test this in a private channel with one official TS3 client first. If official
clients still crash, the next implementation step is replacing the current
`tsclientlib` sender with a TSLib/TS3AudioBot-style packet/client stack.

### Browser Microphone To TS3

For a normal TS3 server with official TS3 clients, use this route:

```text
browser microphone
  -> native bridge decodes Opus
  -> Windows virtual output device
  -> official TeamSpeak 3 desktop client capture device
  -> TS3 server/channel
```

This avoids sending unsafe synthetic C2S audio packets directly through
`tsclientlib`. On the server, install and enable a virtual audio cable, set its
format to 48000 Hz, run an official TeamSpeak 3 desktop client in the target
channel, then configure that TS3 client's capture device to the virtual cable
recording side.

Use these settings in `.env`:

```env
BRIDGE_TS3_SEND_AUDIO=0
BRIDGE_BROWSER_AUDIO_OUTPUT=1
BRIDGE_AUDIO_OUTPUT_DEVICE=CABLE Input
```

`BRIDGE_AUDIO_OUTPUT_DEVICE` is a substring match against Windows output device
names. If your virtual cable uses a different name, put that name here. Leave it
empty only when the virtual cable is the default Windows output device.

Browser microphone access on a public IP requires HTTPS. `http://127.0.0.1` is fine for local testing, but `http://your-public-ip:3050` will not be enough for real voice in modern browsers.

## Public WebRTC Network Ports

The browser and Node voice bridge use the same ICE server configuration. The
default deployment uses `stun:stun.cloudflare.com:3478` and binds server-side
WebRTC media to UDP ports `40000-40100`.

For a cloud deployment, allow inbound UDP `40000-40100` in both the cloud
security group and Windows Firewall. TCP `3050` is the web application port;
UDP `9987` remains the TeamSpeak virtual server voice port.

```powershell
New-NetFirewallRule -DisplayName "TeamSpeak Web WebRTC" -Direction Inbound -Protocol UDP -LocalPort 40000-40100 -Action Allow
```

If `New-NetFirewallRule` is unavailable, use:

```cmd
netsh advfirewall firewall add rule name="TeamSpeak Web WebRTC" dir=in action=allow protocol=UDP localport=40000-40100
```

STUN enables a direct connection when the network topology permits it. If ICE
still fails after the UDP range is open, configure a TURN service by setting
`WEBRTC_ICE_SERVERS` to a JSON array, for example:

```env
WEBRTC_ICE_SERVERS=[{"urls":"turn:turn.example.com:3478","username":"user","credential":"secret"}]
```

## Setup

```powershell
npm ci --omit=dev
Copy-Item .env.example .env
npm run check:runtime
npm start
```

Open:

```text
http://localhost:3050
```

## TS3 Server Requirements

Your TS3 server must expose ServerQuery:

- Raw ServerQuery: TCP `10011`
- Voice virtual server port: usually UDP `9987`

ServerQuery credentials are read only from `.env` on the web server:

```env
TS3_QUERY_USERNAME=serveradmin
TS3_QUERY_PASSWORD=your_serverquery_password
TS3_SERVER_PASSWORD=
TS3_CHANNEL_PASSWORD=
TS3_BRIDGE_DEFAULT_CHANNEL_ID=1
TS3_BRIDGE_DEFAULT_CHANNEL_NAME=保安室
```

If the local TS3 Server `serveradmin` password has been forgotten, run
`一键部署.cmd` and enable **重置本机 TS3 Server 的 serveradmin 密码** in the
deployment window. Select the matching `ts3server.exe`, enter or generate a new
password, and deploy. The tool restarts only that selected TS3 Server process,
starts it once with TeamSpeak's official `serveradmin_password=...` parameter,
verifies the new credentials through ServerQuery, and writes the same password
to `.env`. Back up `ts3server.sqlitedb` first. If TS3 Server is managed as a
Windows service, stop that service before using the reset option and restore it
afterward.

The browser connection dialog does not need the ServerQuery password. If your normal TS3 virtual server has no join password, leave the password field empty.

For public deployment, do not expose ServerQuery credentials to untrusted users. Put this web app behind authentication and prefer HTTPS.
