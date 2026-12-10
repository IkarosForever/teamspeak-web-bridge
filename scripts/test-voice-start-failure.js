const assert = require("node:assert/strict");
const path = require("node:path");
const { VoiceBridgeManager } = require("../src/voice/voiceBridgeManager");

process.env.VOICE_BRIDGE_ADAPTER = "process";
process.env.WEBRTC_ICE_SERVERS = "none";
process.env.TS3_BRIDGE_COMMAND = `"${process.execPath}" "${path.join(__dirname, "failing-bridge-process.js")}"`;
process.env.TS3_BRIDGE_JOIN_CHECK = "1";
process.env.TS3_BRIDGE_JOIN_TIMEOUT_MS = "5000";
process.env.VOICE_BRIDGE_BANNED_COOLDOWN_MS = "60000";
process.env.VOICE_BRIDGE_FAILED_COOLDOWN_MS = "5000";

const manager = new VoiceBridgeManager();
const sent = [];
const ws = { readyState: 1 };
const send = (_ws, type, payload) => {
  sent.push({ type, payload });
};

const ts3 = {
  host: "127.0.0.1",
  queryPort: 10011,
  serverPort: 9987
};

(async () => {
  try {
    await assert.rejects(
      manager.startSession({
        ws,
        send,
        payload: { nickname: "RapidClick", channelId: 1 },
        ts3
      }),
      (error) => error.code === "TS3_CONNECT_BANNED"
    );

    assert.equal(manager.sessions.size, 0);
    assert.ok(
      sent.some((item) => item.type === "voiceStatus" && item.payload.state === "ts3-connect-banned"),
      "Expected a ts3-connect-banned voiceStatus"
    );
    assert.ok(
      sent.some((item) => item.type === "voiceStopped" && item.payload.reason === "start-failed"),
      "Expected failed start to emit voiceStopped"
    );

    await assert.rejects(
      manager.startSession({
        ws,
        send,
        payload: { nickname: "RapidClick", channelId: 1 },
        ts3
      }),
      (error) => error.code === "VOICE_START_COOLDOWN"
    );

    assert.ok(
      sent.some((item) => item.type === "voiceStatus" && item.payload.state === "voice-start-cooldown"),
      "Expected second start to be blocked by cooldown"
    );

    console.log("Voice start failure cooldown test passed.");
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();
