# Bridge Process Protocol

The web server starts one bridge process per web user when:

```env
VOICE_BRIDGE_ADAPTER=process
TS3_BRIDGE_COMMAND=...
```

The bridge process communicates with the Node.js web server through JSON Lines.
Each message is one JSON object followed by `\n`.

## Environment

The process receives:

```text
BRIDGE_SESSION_ID
BRIDGE_NICKNAME
BRIDGE_CHANNEL_ID
BRIDGE_TS3_HOST
BRIDGE_TS3_QUERY_PORT
BRIDGE_TS3_SERVER_PORT
BRIDGE_TS3_QUERY_USERNAME
BRIDGE_TS3_QUERY_PASSWORD
BRIDGE_TS3_SERVER_PASSWORD
BRIDGE_TS3_CHANNEL_PASSWORD
BRIDGE_DEFAULT_CHANNEL_ID
BRIDGE_CHANNEL_NAME
```

## Browser To Bridge

Node writes browser microphone RTP packets to process stdin:

```json
{"type":"browserRtp","sequenceNumber":1,"timestamp":960,"marker":true,"payloadType":111,"payload":"...base64 opus payload..."}
```

`payload` is the RTP payload from the browser WebRTC audio track. With the
current browser configuration this is Opus payload type `111`.

The real bridge must convert these packets into TeamSpeak outbound audio.

## Bridge To Browser

The bridge can write audio from TS3 back to the browser in either of these
formats.

Raw RTP packet:

```json
{"type":"ts3Rtp","rtp":"...base64 serialized rtp packet..."}
```

Opus payload only:

```json
{"type":"ts3Opus","payload":"...base64 opus payload...","sequenceNumber":1,"timestamp":960,"payloadType":111}
```

When `sequenceNumber` or `timestamp` is omitted for `ts3Opus`, Node will assign
monotonic values. The timestamp step is `960` for 48 kHz 20 ms Opus frames.

## Status And Stats

The bridge can write status objects:

```json
{"type":"status","state":"ts3-connected","message":"Bridge client connected to TS3"}
```

The bridge can write stats objects:

```json
{"type":"stats","rtpPackets":100,"rtpBytes":12345}
```

## Stop

Node asks the process to stop by writing:

```json
{"type":"stop"}
```

The process should disconnect from TS3, flush any pending output, and exit.
