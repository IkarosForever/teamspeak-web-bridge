const assert = require("node:assert/strict");
const { RtpHeader, RtpPacket } = require("werift");
const { bridgeMessageToRtpPacket } = require("../src/voice/bridgeAudioPackets");

const state = {};
const opus = bridgeMessageToRtpPacket({
  type: "ts3Opus",
  payload: Buffer.from("opus-frame").toString("base64")
}, state);

assert.equal(opus.header.payloadType, 111);
assert.equal(opus.header.sequenceNumber, 1);
assert.equal(opus.header.timestamp, 960);
assert.equal(opus.payload.toString(), "opus-frame");

const opus2 = bridgeMessageToRtpPacket({
  type: "ts3Opus",
  payload: Buffer.from("opus-frame-2").toString("base64")
}, state);

assert.equal(opus2.header.sequenceNumber, 2);
assert.equal(opus2.header.timestamp, 1920);

const raw = new RtpPacket(
  new RtpHeader({
    payloadType: 111,
    sequenceNumber: 7,
    timestamp: 12345,
    ssrc: 99
  }),
  Buffer.from("raw-rtp")
);

const decoded = bridgeMessageToRtpPacket({
  type: "ts3Rtp",
  rtp: raw.serialize().toString("base64")
});

assert.equal(decoded.header.sequenceNumber, 7);
assert.equal(decoded.header.timestamp, 12345);
assert.equal(decoded.payload.toString(), "raw-rtp");

console.log("Bridge audio packet test passed.");
