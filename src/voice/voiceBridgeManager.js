const { randomUUID } = require("node:crypto");
const {
  RTCPeerConnection,
  useOPUS,
  useAbsSendTime,
  MediaStreamTrack,
  useSdesMid,
  useTransportWideCC
} = require("werift");
const { bridgeMessageToRtpPacket } = require("./bridgeAudioPackets");
const { createTs3BridgeAdapter } = require("./ts3BridgeAdapters");
const {
  getAdditionalHostAddresses,
  getIcePortRange,
  getIceServers,
  incrementCandidateType
} = require("./iceConfig");

class VoiceBridgeManager {
  constructor() {
    this.sessions = new Map();
    this.socketSessionIds = new WeakMap();
    this.socketOperations = new WeakMap();
    this.socketLastStopAt = new WeakMap();
    this.socketStartBlockedUntil = new WeakMap();
  }

  async startSession({ ws, send, payload, ts3 }) {
    return this.runSocketOperation(ws, () => this.startSessionUnlocked({ ws, send, payload, ts3 }));
  }

  async startSessionUnlocked({ ws, send, payload, ts3 }) {
    this.rejectIfStartBlocked(ws, send);
    await this.stopAllForSocketUnlocked(ws);
    await this.waitForRestartCooldown(ws, send);
    this.rejectIfStartBlocked(ws, send);

    const session = {
      id: randomUUID(),
      ws,
      send,
      nickname: sanitizeNickname(payload?.nickname || "WebUser"),
      channelId: Number(payload?.channelId || 0),
      channelCodec: String(payload?.channelCodec || ""),
      channelName: String(payload?.channelName || ""),
      ts3: {
        host: ts3.host,
        queryPort: Number(ts3.queryPort || 10011),
        serverPort: Number(ts3.serverPort || 9987),
        username: ts3.username || "",
        password: ts3.password || "",
        serverPassword: ts3.serverPassword || "",
        channelPassword: ts3.channelPassword || "",
        defaultChannelId: Number(ts3.defaultChannelId || 0),
        defaultChannelName: ts3.defaultChannelName || ""
      },
      state: "starting",
      createdAt: Date.now(),
      peer: null,
      outboundTrack: null,
      outboundRtpState: {},
      outboundRtpPackets: 0,
      outboundRtpBytes: 0,
      adapter: null,
      statsTimer: null,
      ice: {
        browserCandidates: {},
        serverCandidates: {},
        browser: null,
        portRange: getIcePortRange(),
        additionalHostAddresses: getAdditionalHostAddresses()
      }
    };

    session.adapter = createTs3BridgeAdapter(session);
    session.adapter.on("status", (status) => {
      if (this.sessions.get(session.id) === session) {
        this.send(session, "voiceStatus", status);
        if (isTerminalAdapterStatus(status)) {
          this.stopSession(session.id).catch(() => null);
        }
      }
    });
    session.adapter.on("message", (message) => {
      if (this.sessions.get(session.id) === session) {
        this.handleAdapterMessage(session, message);
      }
    });

    this.sessions.set(session.id, session);
    this.socketSessionIds.set(ws, session.id);

    try {
      await session.adapter.start();
    } catch (error) {
      const bridgeError = normalizeBridgeStartError(error);
      const retryAfterMs = this.applyStartFailureCooldown(ws, bridgeError);
      this.send(session, "voiceStatus", {
        state: bridgeError.code === "TS3_CONNECT_BANNED" ? "ts3-connect-banned" : "bridge-start-failed",
        message: bridgeError.message,
        retryAfterMs
      });
      await this.stopSessionUnlocked(session.id, { notify: false });
      this.send(session, "voiceStopped", {
        sessionId: session.id,
        reason: "start-failed",
        code: bridgeError.code,
        retryAfterMs
      });
      throw bridgeError;
    }

    session.statsTimer = setInterval(() => {
      this.send(session, "voiceStats", {
        sessionId: session.id,
        ...this.getSessionStats(session)
      });
    }, 3000);

    this.send(session, "voiceStarted", {
      sessionId: session.id,
      nickname: session.nickname,
      channelId: session.channelId,
      mode: process.env.VOICE_BRIDGE_ADAPTER || "mock"
    });

    return session;
  }

  async handleSignal({ ws, payload }) {
    const session = this.sessions.get(payload?.sessionId);
    if (!session || session.ws !== ws) {
      throw new Error("Voice bridge session not found.");
    }

    if (payload.description?.type === "offer") {
      await this.acceptOffer(session, payload.description);
      return;
    }

    if (payload.candidate) {
      if (!session.peer) return;
      incrementCandidateType(session.ice.browserCandidates, payload.candidate);
      await session.peer.addIceCandidate(payload.candidate);
    }
  }

  updateBrowserDiagnostics({ ws, payload }) {
    const sessionId = payload?.sessionId || this.socketSessionIds.get(ws);
    const session = this.sessions.get(sessionId);
    if (!session || session.ws !== ws) return;
    session.ice.browser = {
      connectionState: String(payload?.connectionState || ""),
      iceConnectionState: String(payload?.iceConnectionState || ""),
      iceGatheringState: String(payload?.iceGatheringState || ""),
      localCandidates: payload?.localCandidates || {},
      remoteCandidates: payload?.remoteCandidates || {},
      candidateErrors: Array.isArray(payload?.candidateErrors) ? payload.candidateErrors.slice(-10) : []
    };
  }

  async updateSessionMute({ ws, inputMuted, outputMuted }) {
    return this.runSocketOperation(ws, async () => {
      const sessionId = this.socketSessionIds.get(ws);
      const session = this.sessions.get(sessionId);
      if (!session || session.ws !== ws) return;
      await session.adapter?.setClientMute?.(Boolean(inputMuted), Boolean(outputMuted));
      session.inputMuted = Boolean(inputMuted);
      session.outputMuted = Boolean(outputMuted);
    });
  }

  async updateClientVolume({ ws, clientId, volumeDb }) {
    return this.runSocketOperation(ws, async () => {
      const sessionId = this.socketSessionIds.get(ws);
      const session = this.sessions.get(sessionId);
      if (!session || session.ws !== ws) return;
      await session.adapter?.setClientVolume?.(Number(clientId), Number(volumeDb));
    });
  }

  getSessionDiagnosticsForSocket(ws) {
    const sessionId = this.socketSessionIds.get(ws);
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      sessionId: session.id,
      nickname: session.nickname,
      channelId: session.channelId,
      createdAt: new Date(session.createdAt).toISOString(),
      state: session.state,
      ice: session.ice,
      adapter: session.adapter?.getStats?.() || {}
    };
  }

  async moveSession({ ws, sessionId, channelId, channelName = "", channelCodec = "", ts3Client, channelPassword = "" }) {
    return this.runSocketOperation(ws, () => this.moveSessionUnlocked({
      ws,
      sessionId,
      channelId,
      channelName,
      channelCodec,
      ts3Client,
      channelPassword
    }));
  }

  async moveSessionUnlocked({ ws, sessionId, channelId, channelName = "", channelCodec = "", ts3Client, channelPassword = "" }) {
    const effectiveSessionId = sessionId || this.socketSessionIds.get(ws);
    const session = this.sessions.get(effectiveSessionId);
    if (!session || session.ws !== ws) {
      throw new Error("Voice bridge session not found.");
    }

    const targetChannelId = Number(channelId || 0);
    if (!targetChannelId) throw new Error("Target channel id is empty.");
    if (!ts3Client) throw new Error("TS3 ServerQuery connection is not available.");

    if (!session.adapter?.moveToChannel) {
      throw new Error("The active TS3 bridge cannot switch channels directly.");
    }

    await session.adapter.moveToChannel(targetChannelId, channelPassword);
    const bridgeClient = await waitForBridgeClientChannel(ts3Client, session.nickname, targetChannelId);
    session.bridgeClientId = Number(bridgeClient.id || 0);
    session.channelId = targetChannelId;
    session.channelName = String(channelName || session.channelName || "");
    session.channelCodec = String(channelCodec || session.channelCodec || "");
    session.ts3.channelPassword = String(channelPassword || "");

    this.send(session, "voiceMoved", {
      channelId: session.channelId,
      channelName: session.channelName,
      bridgeClientId: session.bridgeClientId
    });
    this.send(session, "voiceStatus", {
      state: "ts3-client-moved",
      message: `Moved TS3 bridge client to channel ${session.channelName || session.channelId}.`,
      channelId: session.channelId
    });
  }

  async stopSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    return this.runSocketOperation(session.ws, () => this.stopSessionUnlocked(sessionId));
  }

  async stopSessionUnlocked(sessionId, options = {}) {
    const notify = options.notify !== false;
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    if (this.socketSessionIds.get(session.ws) === sessionId) {
      this.socketSessionIds.delete(session.ws);
    }
    session.state = "stopping";

    if (session.statsTimer) {
      clearInterval(session.statsTimer);
      session.statsTimer = null;
    }

    if (session.peer) {
      await session.peer.close().catch(() => null);
      session.peer = null;
    }
    if (session.outboundTrack) {
      session.outboundTrack.stop();
      session.outboundTrack = null;
    }

    if (session.adapter) {
      await session.adapter.stop().catch(() => null);
      session.adapter = null;
    }

    this.socketLastStopAt.set(session.ws, Date.now());
    if (notify) {
      this.send(session, "voiceStopped", { sessionId });
    }
  }

  async stopAllForSocket(ws) {
    return this.runSocketOperation(ws, () => this.stopAllForSocketUnlocked(ws));
  }

  async stopAllForSocketUnlocked(ws) {
    const sessionIds = new Set();
    const socketSessionId = this.socketSessionIds.get(ws);
    if (socketSessionId) sessionIds.add(socketSessionId);

    for (const session of this.sessions.values()) {
      if (session.ws === ws) sessionIds.add(session.id);
    }

    for (const sessionId of sessionIds) {
      await this.stopSessionUnlocked(sessionId);
    }
  }

  async runSocketOperation(ws, operation) {
    const previous = this.socketOperations.get(ws) || Promise.resolve();
    const current = previous.catch(() => null).then(operation);
    const tracked = current.catch(() => null).finally(() => {
      if (this.socketOperations.get(ws) === tracked) {
        this.socketOperations.delete(ws);
      }
    });
    this.socketOperations.set(ws, tracked);
    return current;
  }

  async waitForRestartCooldown(ws, send) {
    const cooldownMs = nonNegativeNumber(process.env.VOICE_BRIDGE_RESTART_COOLDOWN_MS, 3500);
    const lastStopAt = this.socketLastStopAt.get(ws) || 0;
    const remainingMs = cooldownMs - (Date.now() - lastStopAt);
    if (remainingMs <= 0) return;

    send(ws, "voiceStatus", {
      state: "voice-restart-cooldown",
      message: `Waiting ${Math.ceil(remainingMs / 1000)}s for the previous TS3 bridge client to fully leave before restarting voice.`,
      retryAfterMs: remainingMs
    });
    await sleep(remainingMs);
  }

  rejectIfStartBlocked(ws, send) {
    const blockedUntil = this.socketStartBlockedUntil.get(ws) || 0;
    const remainingMs = blockedUntil - Date.now();
    if (remainingMs <= 0) return;

    const message = `TS3 temporarily refused recent bridge reconnects. Try voice again in ${Math.ceil(remainingMs / 1000)}s.`;
    send(ws, "voiceStatus", {
      state: "voice-start-cooldown",
      message,
      retryAfterMs: remainingMs
    });
    const error = new Error(message);
    error.code = "VOICE_START_COOLDOWN";
    error.retryAfterMs = remainingMs;
    throw error;
  }

  applyStartFailureCooldown(ws, error) {
    const retryAfterMs = error.code === "TS3_CONNECT_BANNED"
      ? nonNegativeNumber(process.env.VOICE_BRIDGE_BANNED_COOLDOWN_MS, 60000)
      : nonNegativeNumber(process.env.VOICE_BRIDGE_FAILED_COOLDOWN_MS, 5000);
    if (retryAfterMs > 0) {
      this.socketStartBlockedUntil.set(ws, Date.now() + retryAfterMs);
    }
    return retryAfterMs;
  }

  async acceptOffer(session, description) {
    const peer = this.createPeer(session);
    session.peer = peer;
    session.state = "negotiating";
    this.send(session, "voiceStatus", {
      sessionId: session.id,
      state: "negotiating",
      message: "正在建立 WebRTC 音频连接。"
    });

    await peer.setRemoteDescription(description);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    this.send(session, "voiceSignal", {
      sessionId: session.id,
      description: toPlainDescription(peer.localDescription || answer)
    });
  }

  createPeer(session) {
    const peer = new RTCPeerConnection({
      codecs: {
        audio: [useOPUS()]
      },
      headerExtensions: {
        audio: [useSdesMid(), useAbsSendTime(), useTransportWideCC()]
      },
      iceServers: getIceServers(),
      icePortRange: getIcePortRange(),
      iceAdditionalHostAddresses: getAdditionalHostAddresses()
    });

    const outboundTrack = new MediaStreamTrack({
      kind: "audio",
      codec: useOPUS()
    });
    session.outboundTrack = outboundTrack;
    peer.addTrack(outboundTrack);

    peer.onIceCandidate.subscribe((candidate) => {
      incrementCandidateType(session.ice.serverCandidates, candidate);
      this.send(session, "voiceSignal", {
        sessionId: session.id,
        candidate: toPlainCandidate(candidate)
      });
    });

    peer.connectionStateChange.subscribe((state) => {
      session.state = state;
      this.send(session, "voiceStatus", {
        sessionId: session.id,
        state,
        message: `WebRTC 状态: ${state}`
      });
    });

    peer.onTrack.subscribe((track) => {
      if (track.kind !== "audio") return;
      this.send(session, "voiceStatus", {
        sessionId: session.id,
        state: "audio-track",
        message: "已接入浏览器麦克风音轨。"
      });

      track.onReceiveRtp.subscribe((packet) => {
        session.adapter?.handleBrowserRtp(packet);
      });
    });

    return peer;
  }

  handleAdapterMessage(session, message) {
    if (message.type === "ts3Rtp" || message.type === "ts3Opus") {
      this.writeBridgeAudioToBrowser(session, message);
      return;
    }

    if (message.type === "status") {
      this.send(session, "voiceStatus", {
        sessionId: session.id,
        state: message.state || "adapter",
        message: message.message || ""
      });
      return;
    }

    this.send(session, "voiceAdapterMessage", {
      sessionId: session.id,
      message
    });
  }

  writeBridgeAudioToBrowser(session, message) {
    if (!session.outboundTrack) return;
    const packet = bridgeMessageToRtpPacket(message, session.outboundRtpState);
    if (!packet) return;

    session.outboundTrack.writeRtp(packet);
    session.outboundRtpPackets += 1;
    session.outboundRtpBytes += packet.payload.length;

    if (session.outboundRtpPackets === 1) {
      this.send(session, "voiceStatus", {
        sessionId: session.id,
        state: "browser-playback",
        message: "已收到桥接进程返回音频，正在发送到浏览器播放。"
      });
    }
  }

  getSessionStats(session) {
    return {
      state: session.state,
      uptimeMs: Date.now() - session.createdAt,
      browserPlayback: {
        rtpPackets: session.outboundRtpPackets,
        rtpBytes: session.outboundRtpBytes
      },
      adapter: session.adapter?.getStats?.() || {}
    };
  }

  send(session, type, payload = {}) {
    session.send(session.ws, type, {
      sessionId: session.id,
      ...payload
    });
  }
}

function sanitizeNickname(value) {
  return String(value || "WebUser")
    .replace(/[^\w\u4e00-\u9fa5 ._-]/g, "")
    .trim()
    .slice(0, 30) || "WebUser";
}

function toPlainDescription(description) {
  if (!description) return null;
  if (typeof description.toJSON === "function") return description.toJSON();
  return {
    type: description.type,
    sdp: description.sdp
  };
}

function toPlainCandidate(candidate) {
  if (!candidate) return null;
  if (typeof candidate.toJSON === "function") return candidate.toJSON();
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForBridgeClientChannel(ts3Client, nickname, channelId) {
  const deadline = Date.now() + nonNegativeNumber(process.env.TS3_BRIDGE_MOVE_TIMEOUT_MS, 7000);
  while (Date.now() < deadline) {
    const client = await ts3Client.findClientByNickname(nickname);
    if (Number(client?.channelId || 0) === Number(channelId)) return client;
    await sleep(250);
  }
  throw new Error("TS3 rejected the channel switch. Check the channel password and Guest permissions.");
}

function nonNegativeNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function isTerminalAdapterStatus(status) {
  const state = String(status?.state || "");
  return state === "adapter-exit" || state === "adapter-error";
}

function normalizeBridgeStartError(error) {
  const message = String(error?.message || error || "");
  const lower = message.toLowerCase();
  if (error?.code === "TS3_CONNECT_BANNED" || lower.includes("connectfailedbanned") || lower.includes("you are banned")) {
    const normalized = new Error(
      "Voice bridge was temporarily refused by TS3 anti-flood protection (ConnectFailedBanned). Wait before starting voice again."
    );
    normalized.code = "TS3_CONNECT_BANNED";
    normalized.cause = error;
    return normalized;
  }

  const normalized = new Error(`Voice bridge failed to join TS3: ${message}`);
  normalized.code = error?.code || "TS3_BRIDGE_START_FAILED";
  normalized.cause = error;
  return normalized;
}

module.exports = {
  VoiceBridgeManager
};
