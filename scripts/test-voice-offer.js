const { VoiceBridgeManager } = require("../src/voice/voiceBridgeManager");
const { RTCPeerConnection, useOPUS } = require("werift");

process.env.VOICE_BRIDGE_ADAPTER = "mock";
process.env.WEBRTC_ICE_SERVERS = "none";

const manager = new VoiceBridgeManager();
const sent = [];
const ws = { readyState: 1 };
const send = (_ws, type, payload) => {
  sent.push({ type, payload });
};

const browserPeer = new RTCPeerConnection({
  codecs: {
    audio: [useOPUS()]
  }
});

(async () => {
  try {
    const offer = await browserPeer.createOffer();
    await browserPeer.setLocalDescription(offer);

    const session = await manager.startSession({
      ws,
      send,
      payload: { nickname: "OfferTest", channelId: 1 },
      ts3: { host: "127.0.0.1", queryPort: 10011, serverPort: 9987 }
    });

    await manager.handleSignal({
      ws,
      payload: {
        sessionId: session.id,
        description: browserPeer.localDescription
      }
    });

    const answer = sent.find((item) => item.type === "voiceSignal" && item.payload.description)?.payload.description;
    if (!answer || answer.type !== "answer" || typeof answer.sdp !== "string") {
      throw new Error("Expected plain WebRTC answer description.");
    }

    await browserPeer.close();
    await manager.stopSession(session.id);
    console.log("Voice offer test passed.");
  } catch (error) {
    await browserPeer.close().catch(() => null);
    console.error(error);
    process.exit(1);
  }
})();
