const { spawn } = require("node:child_process");
const { EventEmitter, setMaxListeners } = require("node:events");
const path = require("node:path");
const { waitForBridgeClientJoin } = require("./bridgeJoinWatcher");

class BaseTs3BridgeAdapter extends EventEmitter {
  constructor(session) {
    super();
    this.session = session;
    this.started = false;
    this.rtpPackets = 0;
    this.rtpBytes = 0;
  }

  async start() {
    this.started = true;
  }

  async stop() {
    this.started = false;
  }

  handleBrowserRtp(packet) {
    const payloadLength = packet?.payload?.length || 0;
    this.rtpPackets += 1;
    this.rtpBytes += payloadLength;
  }

  async moveToChannel() {
    throw new Error("This TS3 bridge adapter does not support direct channel switching.");
  }

  async setClientMute() {
    // Mock sessions do not have a real TS3 client state to synchronize.
  }

  async setClientVolume() {
    // Mock sessions do not have a real TS3 audio mixer.
  }

  getStats() {
    return {
      rtpPackets: this.rtpPackets,
      rtpBytes: this.rtpBytes
    };
  }
}

class MockTs3BridgeAdapter extends BaseTs3BridgeAdapter {
  async start() {
    await super.start();
    this.emit("status", {
      state: "adapter-mock",
      message: "已创建每用户桥接会话，当前使用 mock TS3 adapter，尚未连接真实 TS3 语音客户端。"
    });
  }

  handleBrowserRtp(packet) {
    super.handleBrowserRtp(packet);
    if (this.rtpPackets === 1) {
      this.emit("status", {
        state: "receiving-browser-audio",
        message: "服务端已收到浏览器麦克风 RTP 音频。"
      });
    }
  }
}

class ProcessTs3BridgeAdapter extends BaseTs3BridgeAdapter {
  constructor(session, commandTemplate) {
    super(session);
    this.commandTemplate = commandTemplate;
    this.child = null;
    this.stdoutBuffer = "";
    this.processStats = {};
    this.commandLabel = "";
    this.diagnostic = false;
    this.joinCheckController = null;
    this.stopPromise = null;
    this.expectedStop = false;
    this.startupReady = false;
    this.startupFailure = null;
    this.exitInfo = null;
    this.joinedClient = null;
    this.stdinBroken = false;
    this.muteState = { inputMuted: false, outputMuted: false };
    this.pendingMuteState = null;
    this.muteTimer = null;
  }

  async start() {
    await super.start();
    const launch = buildBridgeLaunch(this.commandTemplate, this.session);
    const { command, args, label, diagnostic } = launch;
    if (!command) {
      throw new Error("TS3 bridge process command is empty.");
    }
    this.commandLabel = label;
    this.diagnostic = Boolean(diagnostic);

    this.child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        BRIDGE_SESSION_ID: this.session.id,
        BRIDGE_NICKNAME: this.session.nickname,
        BRIDGE_CHANNEL_ID: String(this.session.channelId || 0),
        BRIDGE_CHANNEL_CODEC: this.session.channelCodec || "",
        BRIDGE_TS3_HOST: this.session.ts3.host,
        BRIDGE_TS3_QUERY_PORT: String(this.session.ts3.queryPort || 10011),
        BRIDGE_TS3_SERVER_PORT: String(this.session.ts3.serverPort || 9987),
        BRIDGE_TS3_QUERY_USERNAME: this.session.ts3.username || "",
        BRIDGE_TS3_QUERY_PASSWORD: this.session.ts3.password || "",
        BRIDGE_TS3_SERVER_PASSWORD: this.session.ts3.serverPassword || "",
        BRIDGE_TS3_CHANNEL_PASSWORD: this.session.ts3.channelPassword || "",
        BRIDGE_DEFAULT_CHANNEL_ID: String(this.session.ts3.defaultChannelId || 0),
        BRIDGE_CHANNEL_NAME: this.session.ts3.defaultChannelName || "",
        BRIDGE_TS3_SEND_AUDIO: process.env.BRIDGE_TS3_SEND_AUDIO || "0"
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    this.child.stdout.on("data", (chunk) => this.readProcessOutput(chunk));
    this.child.stdin.on("error", (error) => {
      this.stdinBroken = true;
      if (error?.code !== "EPIPE") {
        this.emit("status", {
          state: "adapter-stdin-error",
          message: `TS3 bridge input closed: ${error.message}`
        });
      }
    });
    this.child.stderr.on("data", (chunk) => {
      const message = chunk.toString("utf8").trim();
      if (!message) return;
      const startupFailure = classifyBridgeStartupFailure(message);
      if (startupFailure) {
        this.startupFailure = startupFailure;
        this.emit("startupFailure", startupFailure);
      }
      if (!bridgeStderrEnabled() && !looksLikeBridgeError(message)) return;
      this.emit("status", {
        state: "adapter-stderr",
        message
      });
    });
    this.child.on("error", (error) => {
      this.startupFailure = bridgeError(
        "TS3_BRIDGE_PROCESS_ERROR",
        `TS3 bridge process error: ${error.message}`,
        error
      );
      this.emit("startupFailure", this.startupFailure);
      this.emit("status", {
        state: "adapter-error",
        message: `TS3 bridge process error: ${error.message}`
      });
    });
    this.child.on("exit", (code, signal) => {
      const expectedStop = this.expectedStop;
      this.exitInfo = { code, signal, expectedStop };
      this.emit("processExit", this.exitInfo);
      this.emit("status", {
        state: expectedStop ? "adapter-stopped" : "adapter-exit",
        message: `TS3 bridge process exited: code=${code ?? "null"} signal=${signal ?? "null"}`
      });
      this.child = null;
      this.stdinBroken = true;
      this.expectedStop = false;
    });

    this.emit("status", {
      state: "adapter-process",
      message: `已启动 TS3 bridge process: ${label} pid=${this.child.pid || "unknown"}`
    });

    if (!this.diagnostic && bridgeJoinCheckEnabled()) {
      await this.waitForInitialReady();
      this.startJoinCheck();
    }
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopProcess();
    try {
      await this.stopPromise;
    } finally {
      this.stopPromise = null;
    }
  }

  async stopProcess() {
    await super.stop();
    this.clearPendingMuteUpdate();
    if (this.joinCheckController) {
      this.joinCheckController.abort();
      this.joinCheckController = null;
    }
    const child = this.child;
    if (!child) return;

    this.expectedStop = true;
    this.writeToChild(child, { type: "stop" });

    const gracefulMs = positiveNumber(process.env.TS3_BRIDGE_STOP_GRACE_MS, 2500);
    const exitedGracefully = await waitForChildExit(child, gracefulMs);
    if (!exitedGracefully && !child.killed) {
      child.kill();
      await waitForChildExit(child, 1000);
    }
    if (this.child === child) {
      this.child = null;
    }
  }

  startJoinCheck() {
    const timeoutMs = positiveNumber(process.env.TS3_BRIDGE_JOIN_TIMEOUT_MS, 15000);
    const pollMs = positiveNumber(process.env.TS3_BRIDGE_JOIN_POLL_MS, 1000);
    const controller = new AbortController();
    setMaxListeners(0, controller.signal);
    this.joinCheckController = controller;

    this.emit("status", {
      state: "ts3-client-waiting",
      message: `正在确认 TS3 桥接客户端是否进入频道: ${this.session.nickname}`
    });

    waitForBridgeClientJoin({
      ts3: this.session.ts3,
      nickname: this.session.nickname,
      channelId: this.session.channelId,
      timeoutMs,
      pollMs,
      signal: controller.signal
    }).then((result) => {
      if (!this.started || controller.signal.aborted) return;
      if (result.found) {
        this.joinedClient = result.client;
        this.session.bridgeClientId = result.client.id;
        this.session.channelId = result.client.channelId || this.session.channelId;
        this.emit("status", {
          state: "ts3-client-joined",
          message: `已确认真实 TS3 桥接客户端进入频道: ${result.client.nickname} clid=${result.client.id} cid=${result.client.channelId}`
        });
        return;
      }

      this.emit("status", {
        state: "ts3-client-not-found",
        message: `桥接进程已启动，但 ${timeoutMs}ms 内没有在 TS3 用户列表中看到 ${this.session.nickname}。请检查 TS3_BRIDGE_COMMAND 是否真的启动了普通 TS3 客户端。`
      });
    }).catch((error) => {
      if (error?.name === "AbortError") return;
      this.emit("status", {
        state: "ts3-client-check-error",
        message: `TS3 桥接客户端进入频道检查失败: ${error.message || String(error)}`
      });
    }).finally(() => {
      if (this.joinCheckController === controller) {
        this.joinCheckController = null;
      }
    });
  }

  async waitForInitialReady() {
    if (this.startupReady) return;
    if (this.startupFailure) throw this.startupFailure;
    if (this.exitInfo && !this.exitInfo.expectedStop) {
      throw processExitError(this.exitInfo);
    }

    const timeoutMs = positiveNumber(process.env.TS3_BRIDGE_JOIN_TIMEOUT_MS, 15000);
    const pollMs = positiveNumber(process.env.TS3_BRIDGE_JOIN_POLL_MS, 1000);
    const controller = new AbortController();
    setMaxListeners(0, controller.signal);

    this.emit("status", {
      state: "ts3-client-waiting",
      message: `Waiting for native TS3 bridge to join channel: ${this.session.nickname}`
    });

    const joinCheck = waitForBridgeClientJoin({
      ts3: this.session.ts3,
      nickname: this.session.nickname,
      channelId: this.session.channelId,
      timeoutMs,
      pollMs,
      signal: controller.signal
    }).then((result) => ({ type: "join-check", result })).catch((error) => {
      if (error?.name === "AbortError") {
        return new Promise(() => {});
      }
      this.emit("status", {
        state: "ts3-client-check-error",
        message: `TS3 bridge client join check failed while waiting for native ready: ${error.message || String(error)}`
      });
      return new Promise(() => {});
    });

    const result = await Promise.race([
      waitForAdapterEvent(this, "startupReady").then((message) => ({ type: "ready", message })),
      waitForAdapterEvent(this, "startupFailure").then((error) => ({ type: "failure", error })),
      waitForAdapterEvent(this, "processExit").then((info) => ({ type: "exit", info })),
      joinCheck,
      sleep(timeoutMs).then(() => ({ type: "timeout" }))
    ]).finally(() => controller.abort());

    if (result.type === "ready") return;
    if (result.type === "failure") throw result.error;
    if (result.type === "exit" && !result.info?.expectedStop) {
      if (this.startupFailure) throw this.startupFailure;
      throw processExitError(result.info);
    }
    if (result.type === "join-check" && result.result?.found) {
      this.joinedClient = result.result.client;
      this.session.bridgeClientId = result.result.client.id;
      this.session.channelId = result.result.client.channelId || this.session.channelId;
      return;
    }

    throw bridgeError(
      "TS3_BRIDGE_JOIN_TIMEOUT",
      `TS3 bridge process started, but ${this.session.nickname} did not appear in the TS3 client list within ${timeoutMs}ms.`
    );
  }

  handleBrowserRtp(packet) {
    super.handleBrowserRtp(packet);
    if (!this.started) return;

    const payload = {
      type: "browserRtp",
      sequenceNumber: packet.header.sequenceNumber,
      timestamp: packet.header.timestamp,
      marker: packet.header.marker,
      payloadType: packet.header.payloadType,
      payload: packet.payload.toString("base64")
    };
    this.writeToChild(this.child, payload);
  }

  async moveToChannel(channelId, channelPassword = "") {
    if (!this.started || this.stdinBroken || !this.child?.stdin?.writable) {
      throw new Error("The native TS3 bridge process is not running.");
    }
    const written = this.writeToChild(this.child, {
      type: "channelMove",
      channelId: Number(channelId),
      channelPassword: String(channelPassword || "")
    });
    if (!written) throw new Error("The native TS3 bridge process closed before it could switch channels.");
    this.emit("status", {
      state: "ts3-channel-move-requested",
      message: `Requesting native TS3 client channel switch to ${channelId}.`
    });
  }

  async setClientMute(inputMuted, outputMuted) {
    if (!this.started || this.stdinBroken || !this.child?.stdin?.writable) return;
    this.pendingMuteState = {
      inputMuted: Boolean(inputMuted),
      outputMuted: Boolean(outputMuted)
    };
    if (this.muteTimer) clearTimeout(this.muteTimer);
    this.muteTimer = setTimeout(() => this.flushPendingMuteUpdate(), 140);
  }

  clearPendingMuteUpdate() {
    if (this.muteTimer) clearTimeout(this.muteTimer);
    this.muteTimer = null;
    this.pendingMuteState = null;
  }

  flushPendingMuteUpdate() {
    this.muteTimer = null;
    const desired = this.pendingMuteState;
    this.pendingMuteState = null;
    if (!desired || !this.started || this.stdinBroken || !this.child?.stdin?.writable) return;

    const inputChanged = desired.inputMuted !== this.muteState.inputMuted;
    const outputChanged = desired.outputMuted !== this.muteState.outputMuted;
    if (!inputChanged && !outputChanged) return;

    const message = { type: "clientMute" };
    if (inputChanged) message.inputMuted = desired.inputMuted;
    if (outputChanged) message.outputMuted = desired.outputMuted;
    if (this.writeToChild(this.child, message)) {
      this.muteState = desired;
    }
  }

  async setClientVolume(clientId, volumeDb) {
    if (!this.started || this.stdinBroken || !this.child?.stdin?.writable) return;
    this.writeToChild(this.child, {
      type: "clientVolume",
      clientId: Number(clientId),
      volumeDb: Math.max(-20, Math.min(20, Number(volumeDb) || 0))
    });
  }

  readProcessOutput(chunk) {
    this.stdoutBuffer += chunk.toString("utf8");
    const lines = this.stdoutBuffer.split(/\r?\n/);
    this.stdoutBuffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line);
        if (message.type === "stats") {
          this.processStats = message;
          continue;
        }
        if (message.type === "status" && message.state === "ts3-connected") {
          this.startupReady = true;
          this.emit("startupReady", message);
        }
        this.emit("message", message);
      } catch {
        this.emit("status", {
          state: "adapter-output",
          message: line
        });
      }
    }
  }

  writeToChild(child, payload) {
    if (!child?.stdin?.writable || this.stdinBroken) return false;
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (!error) return;
        this.stdinBroken = true;
        if (error.code !== "EPIPE") {
          this.emit("status", {
            state: "adapter-stdin-error",
            message: `TS3 bridge input failed: ${error.message}`
          });
        }
      });
      return true;
    } catch (error) {
      this.stdinBroken = true;
      if (error?.code !== "EPIPE") {
        this.emit("status", {
          state: "adapter-stdin-error",
          message: `TS3 bridge input failed: ${error.message || String(error)}`
        });
      }
      return false;
    }
  }

  getStats() {
    return {
      ...super.getStats(),
      pid: this.child?.pid || null,
      command: this.commandLabel,
      process: this.processStats
    };
  }
}

function createTs3BridgeAdapter(session) {
  const mode = (process.env.VOICE_BRIDGE_ADAPTER || "mock").toLowerCase();
  if (mode === "process") {
    return new ProcessTs3BridgeAdapter(session, process.env.TS3_BRIDGE_COMMAND || "");
  }
  return new MockTs3BridgeAdapter(session);
}

function buildBridgeLaunch(commandTemplate, session) {
  if (!String(commandTemplate || "").trim()) {
    const scriptPath = path.join(__dirname, "..", "..", "scripts", "bridge-process.js");
    return {
      command: process.execPath,
      args: [
        scriptPath,
        "--session",
        session.id,
        "--host",
        session.ts3.host,
        "--port",
        String(session.ts3.serverPort || 9987),
        "--nickname",
        session.nickname,
        "--channel",
        String(session.channelId || 0)
      ],
      label: "bundled diagnostic bridge",
      diagnostic: true
    };
  }

  const commandLine = renderTemplate(commandTemplate, session);
  const [command, ...args] = splitCommandLine(commandLine);
  return {
    command,
    args,
    label: commandLine,
    diagnostic: false
  };
}

function renderTemplate(template, session) {
  return String(template || "")
    .replaceAll("{sessionId}", session.id)
    .replaceAll("{host}", session.ts3.host)
    .replaceAll("{queryPort}", String(session.ts3.queryPort || 10011))
    .replaceAll("{serverPort}", String(session.ts3.serverPort))
    .replaceAll("{nickname}", quoteValue(session.nickname))
    .replaceAll("{channelId}", String(session.channelId || 0))
    .replaceAll("{defaultChannelId}", String(session.ts3.defaultChannelId || 0))
    .replaceAll("{channelName}", quoteValue(session.ts3.defaultChannelName || ""))
    .replaceAll("{serverPassword}", quoteValue(session.ts3.serverPassword || ""))
    .replaceAll("{channelPassword}", quoteValue(session.ts3.channelPassword || ""));
}

function quoteValue(value) {
  return String(value ?? "").replace(/"/g, '\\"');
}

function splitCommandLine(commandLine) {
  const args = [];
  let current = "";
  let quoted = false;
  let tokenStarted = false;

  for (let i = 0; i < commandLine.length; i += 1) {
    const char = commandLine[i];
    if (char === '"') {
      quoted = !quoted;
      tokenStarted = true;
      continue;
    }
    if (char === " " && !quoted) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }
    tokenStarted = true;
    current += char;
  }

  if (tokenStarted) args.push(current);
  return args;
}

function bridgeJoinCheckEnabled() {
  const raw = String(process.env.TS3_BRIDGE_JOIN_CHECK || "1").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(raw);
}

function bridgeStderrEnabled() {
  const raw = String(process.env.TS3_BRIDGE_SHOW_STDERR || "0").trim().toLowerCase();
  return ["1", "true", "on", "yes"].includes(raw);
}

function looksLikeBridgeError(message) {
  const text = String(message || "").toLowerCase();
  return text.includes(" error") || text.includes("error:") || text.includes("panic") || text.includes("failed");
}

function classifyBridgeStartupFailure(message) {
  const text = String(message || "").toLowerCase();
  if (
    text.includes("serverpassword") ||
    text.includes("server password") ||
    text.includes("invalid password") ||
    text.includes("password invalid")
  ) {
    return bridgeError(
      "TS3_SERVER_PASSWORD_INVALID",
      "TS3 server password was rejected. Check the password and try again."
    );
  }
  if (text.includes("connectfailedbanned") || text.includes("you are banned")) {
    return bridgeError(
      "TS3_CONNECT_BANNED",
      "TS3 server temporarily refused the bridge client because of rapid reconnects (ConnectFailedBanned). Wait before starting voice again."
    );
  }
  if (
    text.includes("ts3 connection failed before first server state") ||
    text.includes("failed to start ts3 client connection")
  ) {
    return bridgeError(
      "TS3_CONNECT_FAILED",
      "TS3 bridge client failed before it fully joined the server."
    );
  }
  return null;
}

function bridgeError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function processExitError(info = {}) {
  return bridgeError(
    "TS3_BRIDGE_PROCESS_EXITED",
    `TS3 bridge process exited before it joined the server: code=${info.code ?? "null"} signal=${info.signal ?? "null"}`
  );
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function waitForAdapterEvent(emitter, eventName) {
  return new Promise((resolve) => {
    emitter.once(eventName, resolve);
  });
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}

function waitForChildExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = (exited) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    child.once("exit", onExit);
  });
}

module.exports = {
  BaseTs3BridgeAdapter,
  MockTs3BridgeAdapter,
  ProcessTs3BridgeAdapter,
  buildBridgeLaunch,
  createTs3BridgeAdapter,
  splitCommandLine
};
