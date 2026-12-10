const { RtpHeader, RtpPacket } = require("werift");

const DEFAULT_OPUS_PAYLOAD_TYPE = 111;
const DEFAULT_OPUS_TIMESTAMP_STEP = 960;

function bridgeMessageToRtpPacket(message, state = {}) {
  if (!message || typeof message !== "object") return null;

  if (message.type === "ts3Rtp") {
    const encoded = message.rtp || message.packet || message.payload;
    if (!encoded) return null;
    return RtpPacket.deSerialize(Buffer.from(encoded, "base64"));
  }

  if (message.type !== "ts3Opus") return null;

  const payload = Buffer.from(message.payload || "", "base64");
  if (!payload.length) return null;

  state.sequenceNumber = next16(message.sequenceNumber, state.sequenceNumber);
  state.timestamp = next32(message.timestamp, state.timestamp, DEFAULT_OPUS_TIMESTAMP_STEP);
  state.ssrc = Number(message.ssrc || state.ssrc || 0x57544252);

  return new RtpPacket(
    new RtpHeader({
      marker: Boolean(message.marker),
      payloadType: Number(message.payloadType || state.payloadType || DEFAULT_OPUS_PAYLOAD_TYPE),
      sequenceNumber: state.sequenceNumber,
      timestamp: state.timestamp,
      ssrc: state.ssrc
    }),
    payload
  );
}

function next16(value, previous = 0) {
  if (value !== undefined && value !== null && value !== "") {
    return Number(value) & 0xffff;
  }
  return (Number(previous || 0) + 1) & 0xffff;
}

function next32(value, previous = 0, step = DEFAULT_OPUS_TIMESTAMP_STEP) {
  if (value !== undefined && value !== null && value !== "") {
    return Number(value) >>> 0;
  }
  return (Number(previous || 0) + Number(step || 0)) >>> 0;
}

module.exports = {
  DEFAULT_OPUS_PAYLOAD_TYPE,
  DEFAULT_OPUS_TIMESTAMP_STEP,
  bridgeMessageToRtpPacket
};
