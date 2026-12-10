const readline = require("node:readline");

const args = parseArgs(process.argv.slice(2));
const state = {
  sessionId: args.session || process.env.BRIDGE_SESSION_ID || "unknown",
  host: args.host || process.env.BRIDGE_TS3_HOST || "127.0.0.1",
  port: Number(args.port || process.env.BRIDGE_TS3_SERVER_PORT || 9987),
  nickname: args.nickname || process.env.BRIDGE_NICKNAME || "WebBridge",
  channelId: Number(args.channel || process.env.BRIDGE_CHANNEL_ID || 0),
  startedAt: Date.now(),
  rtpPackets: 0,
  rtpBytes: 0,
  lastSequenceNumber: null,
  loopback: args.loopback === "true" || process.env.BRIDGE_DIAGNOSTIC_LOOPBACK === "1"
};

let shuttingDown = false;

emit({
  type: "status",
  state: "diagnostic-started",
  message: `诊断桥接进程已启动: ${state.nickname} -> ${state.host}:${state.port} channel=${state.channelId}`
});

emit({
  type: "status",
  state: "ts3-client-placeholder",
  message: "当前进程用于验证每网页用户一个桥接进程和浏览器 RTP 输入；还不是真实 TS3 语音客户端。"
});

const statsTimer = setInterval(() => emitStats(), 5000);

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  if (!line.trim()) return;

  let message;
  try {
    message = JSON.parse(line);
  } catch {
    emit({
      type: "status",
      state: "invalid-stdin",
      message: "桥接进程收到无法解析的 stdin 数据。"
    });
    return;
  }

  if (message.type === "stop") {
    shutdown(0);
    return;
  }

  if (message.type === "browserRtp") {
    handleBrowserRtp(message);
  }
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function handleBrowserRtp(message) {
  const payloadBytes = Buffer.byteLength(message.payload || "", "base64");
  state.rtpPackets += 1;
  state.rtpBytes += payloadBytes;
  state.lastSequenceNumber = message.sequenceNumber;

  if (state.rtpPackets === 1) {
    emit({
      type: "status",
      state: "diagnostic-receiving-rtp",
      message: "诊断桥接进程已收到第一包浏览器麦克风 RTP。"
    });
  }

  if (state.rtpPackets % 250 === 0) {
    emitStats();
  }

  if (state.loopback) {
    emit({
      type: "ts3Opus",
      state: "diagnostic-loopback",
      payload: message.payload,
      sequenceNumber: message.sequenceNumber,
      timestamp: message.timestamp,
      marker: message.marker,
      payloadType: message.payloadType || 111
    });
  }
}

function emitStats() {
  emit({
    type: "stats",
    state: "diagnostic-stats",
    sessionId: state.sessionId,
    uptimeMs: Date.now() - state.startedAt,
    rtpPackets: state.rtpPackets,
    rtpBytes: state.rtpBytes,
    lastSequenceNumber: state.lastSequenceNumber,
    loopback: state.loopback
  });
}

function emit(message) {
  process.stdout.write(`${JSON.stringify({
    timestamp: new Date().toISOString(),
    sessionId: state.sessionId,
    ...message
  })}\n`);
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(statsTimer);
  emit({
    type: "status",
    state: "diagnostic-stopped",
    message: "诊断桥接进程已停止。"
  });
  process.exit(code);
}

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    result[key] = value;
  }
  return result;
}
