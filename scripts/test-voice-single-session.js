const assert = require("node:assert/strict");
const { VoiceBridgeManager } = require("../src/voice/voiceBridgeManager");

process.env.VOICE_BRIDGE_ADAPTER = "mock";
process.env.WEBRTC_ICE_SERVERS = "none";
process.env.VOICE_BRIDGE_RESTART_COOLDOWN_MS = "1";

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
    const firstStart = manager.startSession({
      ws,
      send,
      payload: { nickname: "RapidClick", channelId: 1 },
      ts3
    });
    const secondStart = manager.startSession({
      ws,
      send,
      payload: { nickname: "RapidClick", channelId: 1 },
      ts3
    });

    const [first, second] = await Promise.all([firstStart, secondStart]);

    assert.notEqual(first.id, second.id);
    assert.equal(manager.sessions.size, 1);
    assert.equal(manager.sessions.has(first.id), false);
    assert.equal(manager.sessions.has(second.id), true);

    const stopped = sent.find((item) => item.type === "voiceStopped" && item.payload.sessionId === first.id);
    assert.ok(stopped, "Expected first rapid-start session to be stopped");

    await manager.stopAllForSocket(ws);
    assert.equal(manager.sessions.size, 0);

    console.log("Voice single-session guard test passed.");
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
})();
