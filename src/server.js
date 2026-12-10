require("dotenv").config();

const path = require("node:path");
const http = require("node:http");
const express = require("express");
const { WebSocketServer } = require("ws");
const { Ts3QueryClient } = require("./ts3QueryClient");
const { VoiceBridgeManager } = require("./voice/voiceBridgeManager");
const { getIcePortRange, getIceServers } = require("./voice/iceConfig");
const { initializeRuntimeLogs, installFatalRuntimeLogging } = require("./runtimeLogs");

const PORT = Number(process.env.PORT || 3050);

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
const voiceBridge = new VoiceBridgeManager();
const runtimeLogs = initializeRuntimeLogs(path.join(__dirname, "..", "logs"));
installFatalRuntimeLogging(runtimeLogs);

app.use((_req, res, next) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/defaults", (_req, res) => {
  res.json({
    host: process.env.TS3_HOST || "127.0.0.1",
    queryPort: Number(process.env.TS3_QUERY_PORT || 10011),
    serverPort: Number(process.env.TS3_SERVER_PORT || 9987),
    username: process.env.TS3_QUERY_USERNAME || "serveradmin",
    nickname: process.env.TS3_QUERY_NICKNAME || "WebBridge",
    defaultChannelId: Number(process.env.TS3_BRIDGE_DEFAULT_CHANNEL_ID || 0),
    defaultChannelName: process.env.TS3_BRIDGE_DEFAULT_CHANNEL_NAME || "",
    hasPassword: Boolean(process.env.TS3_QUERY_PASSWORD),
    voiceRestartCooldownMs: Number(process.env.VOICE_BRIDGE_RESTART_COOLDOWN_MS || 3500),
    voiceBannedCooldownMs: Number(process.env.VOICE_BRIDGE_BANNED_COOLDOWN_MS || 60000),
    iceServers: getIceServers(),
    icePortRange: getIcePortRange()
  });
});

function send(ws, type, payload = {}) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ type, payload, timestamp: new Date().toISOString() }));
  }
}

async function sendSnapshot(ws, client, bridgeNickname = "") {
  const snapshot = await client.getSnapshot();
  await client.registerChannelTextNotifications(snapshot.channels.map((channel) => channel.id)).catch(() => null);
  const bridgeClient = findBridgeClient(snapshot.clients, bridgeNickname);
  snapshot.webClient = bridgeClient ? {
    id: bridgeClient.id,
    nickname: bridgeClient.nickname,
    channelId: bridgeClient.channelId
  } : null;
  if (bridgeClient?.databaseId) {
    try {
      const accessByChannel = await client.getChannelAccessForClient(bridgeClient.databaseId, snapshot.channels);
      snapshot.channels = snapshot.channels.map((channel) => ({
        ...channel,
        access: accessByChannel.get(channel.id) || unknownChannelAccess()
      }));
    } catch (error) {
      snapshot.channels = snapshot.channels.map((channel) => ({
        ...channel,
        access: unknownChannelAccess()
      }));
      send(ws, "warning", {
        message: `Could not read Guest channel permissions: ${error.message || String(error)}`
      });
    }
  } else {
    snapshot.channels = snapshot.channels.map((channel) => ({
      ...channel,
      access: unknownChannelAccess()
    }));
  }
  send(ws, "snapshot", snapshot);
}

async function sendClientStates(ws, client) {
  const clients = (await client.getClients()).filter((entry) => entry.type === "user");
  send(ws, "clientStates", { clients });
}

function unknownChannelAccess() {
  return {
    known: false,
    canJoin: false,
    subscribed: false
  };
}

function findBridgeClient(clients, nickname) {
  const expected = String(nickname || "").trim();
  if (!expected) return null;
  return (clients || []).find((client) => client.nickname === expected) ||
    (clients || []).find((client) => client.nickname.startsWith(expected) && /^[1-9]\d*$/.test(client.nickname.slice(expected.length))) ||
    null;
}

async function getVoiceClientChannelAccess(client, config, channelId) {
  const snapshot = await client.getSnapshot();
  const bridgeClient = findBridgeClient(snapshot.clients, config?.nickname);
  if (!bridgeClient?.databaseId) return unknownChannelAccess();
  const accessByChannel = await client.getChannelAccessForClient(bridgeClient.databaseId, [{ id: channelId }]);
  return accessByChannel.get(Number(channelId)) || unknownChannelAccess();
}

function shouldRefreshAfterEvent(event) {
  const refreshEvents = new Set([
    "notifycliententerview",
    "notifyclientleftview",
    "notifyclientmoved",
    "notifyclientupdated",
    "notifychanneledited",
    "notifychannelcreated",
    "notifychanneldeleted",
    "notifychannelmoved",
    "notifyserveredited",
    "notifyserverupdated"
  ]);
  return refreshEvents.has(String(event?.type || "").toLowerCase());
}

wss.on("connection", (ws) => {
  let ts3 = null;
  let ts3Config = null;
  let refreshTimer = null;
  let clientStateTimer = null;
  let clientStateRefreshPending = false;
  let intentionalLeave = false;
  const connectedAt = Date.now();
  let lastHeartbeatAt = null;

  const clearRefresh = () => {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (clientStateTimer) {
      clearInterval(clientStateTimer);
      clientStateTimer = null;
    }
    clientStateRefreshPending = false;
  };

  const closeTs3 = () => {
    clearRefresh();
    if (ts3) {
      ts3.disconnect();
      ts3 = null;
    }
    ts3Config = null;
  };

  ws.on("message", async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      send(ws, "error", { message: "Invalid JSON message." });
      return;
    }

    try {
      if (message.type === "heartbeat") {
        lastHeartbeatAt = Date.now();
        send(ws, "heartbeat");
        return;
      }

      if (message.type === "pageClosing") {
        intentionalLeave = true;
        return;
      }

      if (message.type === "connect") {
        await voiceBridge.stopAllForSocket(ws);
        closeTs3();
        const config = {
          host: message.payload?.host || process.env.TS3_HOST || "127.0.0.1",
          queryPort: message.payload?.queryPort || process.env.TS3_QUERY_PORT || 10011,
          serverPort: message.payload?.serverPort || process.env.TS3_SERVER_PORT || 9987,
          username: process.env.TS3_QUERY_USERNAME || "",
          password: process.env.TS3_QUERY_PASSWORD || "",
          nickname: message.payload?.nickname || process.env.TS3_QUERY_NICKNAME || "WebBridge",
          serverPassword: message.payload?.serverPassword || process.env.TS3_SERVER_PASSWORD || "",
          channelPassword: process.env.TS3_CHANNEL_PASSWORD || "",
          defaultChannelId: Number(process.env.TS3_BRIDGE_DEFAULT_CHANNEL_ID || 0),
          defaultChannelName: process.env.TS3_BRIDGE_DEFAULT_CHANNEL_NAME || ""
        };
        ts3Config = config;

        const queryClient = new Ts3QueryClient(config);
        ts3 = queryClient;
        queryClient.on("notification", async (event) => {
          send(ws, "event", event);
          if (shouldRefreshAfterEvent(event)) {
            await sendSnapshot(ws, queryClient, ts3Config?.nickname).catch((error) => send(ws, "error", { message: error.message }));
          }
        });
        queryClient.on("close", () => {
          if (ts3 !== queryClient) return;
          clearRefresh();
          ts3 = null;
          send(ws, "status", { state: "disconnected" });
          send(ws, "error", { message: "TS3 ServerQuery connection closed. Please reconnect." });
        });

        send(ws, "status", { state: "connecting" });
        await queryClient.connect();
        send(ws, "status", { state: "connected" });
        await sendSnapshot(ws, queryClient, ts3Config.nickname);

        const refreshClientStates = () => {
          if (ts3 !== queryClient || clientStateRefreshPending) return;
          clientStateRefreshPending = true;
          sendClientStates(ws, queryClient)
            .catch((error) => send(ws, "warning", { message: `Could not refresh live client state: ${error.message}` }))
            .finally(() => {
              clientStateRefreshPending = false;
            });
        };
        refreshClientStates();
        clientStateTimer = setInterval(refreshClientStates, 500);

        refreshTimer = setInterval(() => {
          if (ts3 === queryClient) {
            sendSnapshot(ws, queryClient, ts3Config?.nickname).catch((error) => send(ws, "error", { message: error.message }));
          }
        }, 15000);
        return;
      }

      if (message.type === "disconnect") {
        intentionalLeave = true;
        await voiceBridge.stopAllForSocket(ws);
        closeTs3();
        send(ws, "status", { state: "disconnected" });
        return;
      }

      if (!ts3) {
        send(ws, "error", { message: "Connect to a TS3 ServerQuery first." });
        return;
      }

      if (message.type === "refresh") {
        await sendSnapshot(ws, ts3, ts3Config?.nickname);
        return;
      }

      if (message.type === "sendText") {
        await ts3.sendTextMessage(message.payload || {});
        send(ws, "messageSent", {
          message: message.payload?.message || "",
          targetMode: message.payload?.targetMode || 3,
          target: message.payload?.target || 0
        });
        return;
      }

      if (message.type === "voiceStart") {
        if (!ts3Config) {
          send(ws, "error", { message: "Connect to a TS3 server before starting voice bridge." });
          return;
        }

        const payload = { ...(message.payload || {}) };
        if (!Number(payload.channelId || 0) && Number(ts3Config.defaultChannelId || 0)) {
          payload.channelId = Number(ts3Config.defaultChannelId);
        }
        if (!Number(payload.channelId || 0) && ts3Config.defaultChannelName) {
          const channel = await ts3.findChannelByName(ts3Config.defaultChannelName).catch(() => null);
          if (channel?.id) payload.channelId = channel.id;
        }
        if (Number(payload.channelId || 0)) {
          const channel = await ts3.getChannelById(payload.channelId).catch(() => null);
          if (channel) {
            payload.channelCodec = channel.codec || "";
            payload.channelName = channel.name || "";
          }
        }

        await voiceBridge.startSession({
          ws,
          send,
          payload,
          ts3: ts3Config
        });
        return;
      }

      if (message.type === "voiceMove") {
        const channelId = Number(message.payload?.channelId || 0);
        if (!channelId) {
          send(ws, "error", { message: "Target channel id is empty." });
          return;
        }

        const channel = await ts3.getChannelById(channelId).catch(() => null);
        if (!channel) {
          throw new Error("Target channel does not exist.");
        }
        const access = await getVoiceClientChannelAccess(ts3, ts3Config, channelId);
        if (!access.known) {
          throw new Error("Guest channel permissions are still being determined. Try again in a moment.");
        }
        if (!access.canJoin) {
          send(ws, "channelJoinDenied", {
            channelId,
            channelName: channel.name || String(channelId)
          });
          return;
        }
        const channelPassword = String(message.payload?.channelPassword || "");
        if (channel.password && !channelPassword) {
          throw new Error("This channel requires a password.");
        }
        await voiceBridge.moveSession({
          ws,
          sessionId: message.payload?.sessionId,
          channelId,
          channelName: channel?.name || "",
          channelCodec: channel?.codec || "",
          ts3Client: ts3,
          channelPassword
        });
        await sendSnapshot(ws, ts3, ts3Config?.nickname);
        return;
      }

      if (message.type === "voiceSignal") {
        await voiceBridge.handleSignal({ ws, payload: message.payload || {} });
        return;
      }

      if (message.type === "voiceDiagnostic") {
        voiceBridge.updateBrowserDiagnostics({ ws, payload: message.payload || {} });
        return;
      }

      if (message.type === "voiceMute") {
        await voiceBridge.updateSessionMute({
          ws,
          inputMuted: message.payload?.inputMuted,
          outputMuted: message.payload?.outputMuted
        });
        return;
      }

      if (message.type === "clientVolume") {
        await voiceBridge.updateClientVolume({
          ws,
          clientId: message.payload?.clientId,
          volumeDb: message.payload?.volumeDb
        });
        return;
      }

      if (message.type === "voiceStop") {
        const sessionId = message.payload?.sessionId;
        if (sessionId) {
          await voiceBridge.stopSession(sessionId);
        } else {
          await voiceBridge.stopAllForSocket(ws);
        }
        return;
      }

      send(ws, "error", { message: `Unknown message type: ${message.type}` });
    } catch (error) {
      send(ws, "error", { message: error.message || String(error) });
      if (message.type === "connect") {
        closeTs3();
        send(ws, "status", { state: "disconnected" });
      }
    }
  });

  ws.on("close", (code, reason) => {
    const diagnostics = voiceBridge.getSessionDiagnosticsForSocket(ws);
    if (!intentionalLeave) {
      runtimeLogs.writeUnexpectedLeave({
        websocketState: ws.readyState,
        websocketCloseCode: Number(code || 0),
        websocketCloseReason: Buffer.isBuffer(reason) ? reason.toString("utf8") : String(reason || ""),
        connectedForMs: Date.now() - connectedAt,
        lastHeartbeatAt: lastHeartbeatAt ? new Date(lastHeartbeatAt).toISOString() : null,
        ts3Host: ts3Config?.host || null,
        nickname: ts3Config?.nickname || null,
        connected: Boolean(ts3),
        voice: diagnostics
      });
    }
    voiceBridge.stopAllForSocket(ws).catch((error) => {
      runtimeLogs.writeCrash(error, {
        kind: "websocket-close-cleanup",
        voice: diagnostics
      });
    });
    closeTs3();
  });
  send(ws, "status", { state: "idle" });
});

server.listen(PORT, () => {
  console.log(`TeamSpeak web interface running at http://localhost:${PORT}`);
});
