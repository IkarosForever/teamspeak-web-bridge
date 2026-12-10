const net = require("node:net");
const { EventEmitter } = require("node:events");

const DEFAULT_TIMEOUT_MS = 10000;

function escapeTs3(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\//g, "\\/")
    .replace(/\|/g, "\\p")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/ /g, "\\s");
}

function unescapeTs3(value) {
  return String(value ?? "").replace(/\\([sp\/\\abfnrtv])/g, (_, code) => {
    switch (code) {
      case "s":
        return " ";
      case "p":
        return "|";
      case "/":
        return "/";
      case "\\":
        return "\\";
      case "a":
        return "\u0007";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "v":
        return "\v";
      default:
        return code;
    }
  });
}

function parseKeyValues(chunk) {
  const item = {};
  if (!chunk) return item;

  for (const pair of chunk.split(" ")) {
    if (!pair) continue;
    const index = pair.indexOf("=");
    if (index === -1) {
      item[unescapeTs3(pair)] = true;
      continue;
    }
    const key = unescapeTs3(pair.slice(0, index));
    const value = unescapeTs3(pair.slice(index + 1));
    item[key] = value;
  }

  return item;
}

function parseRecords(lines) {
  const text = lines.join("|").trim();
  if (!text) return [];
  return text.split("|").filter(Boolean).map(parseKeyValues);
}

function parseError(line) {
  return parseKeyValues(line.replace(/^error\s+/, ""));
}

class Ts3QueryClient extends EventEmitter {
  constructor(config) {
    super();
    this.config = {
      host: config.host,
      queryPort: Number(config.queryPort || 10011),
      serverPort: Number(config.serverPort || 9987),
      username: config.username || "",
      password: config.password || "",
      nickname: config.nickname || "WebBridge",
      timeoutMs: Number(config.timeoutMs || DEFAULT_TIMEOUT_MS)
    };

    this.socket = null;
    this.buffer = "";
    this.pending = null;
    this.greetingSeen = false;
    this.connected = false;
    this.queue = Promise.resolve();
    this.registeredChannelTextIds = new Set();
    this.channelAccessCache = new Map();
  }

  async connect() {
    if (this.socket) return;

    await new Promise((resolve, reject) => {
      const socket = net.createConnection(
        { host: this.config.host, port: this.config.queryPort },
        resolve
      );

      socket.setEncoding("utf8");
      socket.setKeepAlive(true, 30000);
      socket.on("data", (data) => this.handleData(data));
      socket.on("error", reject);
      socket.on("close", () => {
        this.connected = false;
        this.socket = null;
        this.emit("close");
      });

      this.socket = socket;
    });

    this.connected = true;

    if (this.config.username && this.config.password) {
      await this.command(`login ${escapeTs3(this.config.username)} ${escapeTs3(this.config.password)}`);
    }

    await this.command(`use port=${Number(this.config.serverPort)}`);

    if (this.config.nickname) {
      await this.command(`clientupdate client_nickname=${escapeTs3(this.config.nickname)}`).catch(() => null);
    }

    await this.registerNotifications();
  }

  async registerNotifications() {
    const registrations = [
      "servernotifyregister event=server",
      "servernotifyregister event=channel id=0",
      "servernotifyregister event=textserver",
      "servernotifyregister event=textprivate"
    ];

    for (const command of registrations) {
      await this.command(command).catch(() => null);
    }
  }

  async registerChannelTextNotifications(channelIds) {
    for (const channelId of channelIds || []) {
      const id = Number(channelId || 0);
      if (!id || this.registeredChannelTextIds.has(id)) continue;
      this.registeredChannelTextIds.add(id);
      await this.command(`servernotifyregister event=textchannel id=${id}`).catch(() => null);
    }
  }

  disconnect() {
    if (!this.socket) return;
    this.socket.end("quit\n");
    this.socket.destroy();
    this.socket = null;
    this.pending = null;
    this.connected = false;
  }

  command(commandText) {
    const next = this.queue.then(
      () => this.runCommand(commandText),
      () => this.runCommand(commandText)
    );
    this.queue = next.catch(() => null);
    return next;
  }

  runCommand(commandText) {
    if (!this.socket || !this.connected) {
      return Promise.reject(new Error("Not connected to TS3 ServerQuery."));
    }
    if (this.pending) {
      return Promise.reject(new Error("A TS3 ServerQuery command is already running."));
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending = null;
        reject(new Error(`TS3 command timed out: ${commandText}`));
      }, this.config.timeoutMs);

      this.pending = {
        commandText,
        lines: [],
        resolve,
        reject,
        timeout
      };

      this.socket.write(`${commandText}\n`);
    });
  }

  handleData(data) {
    this.buffer += data.replace(/\r/g, "");

    let index;
    while ((index = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      this.handleLine(line);
    }
  }

  handleLine(line) {
    if (line === "TS3" || line.startsWith("Welcome to the TeamSpeak")) {
      this.greetingSeen = true;
      return;
    }

    if (line.startsWith("notify")) {
      const space = line.indexOf(" ");
      const eventName = space === -1 ? line : line.slice(0, space);
      const payload = space === -1 ? {} : parseKeyValues(line.slice(space + 1));
      this.emit("notification", { type: eventName, payload });
      return;
    }

    if (!this.pending) {
      this.emit("raw", line);
      return;
    }

    if (line.startsWith("error ")) {
      const result = parseError(line);
      const pending = this.pending;
      clearTimeout(pending.timeout);
      this.pending = null;

      if (result.id === "0") {
        pending.resolve({
          raw: pending.lines,
          records: parseRecords(pending.lines),
          error: result
        });
      } else {
        const error = new Error(result.msg || `TS3 error id=${result.id}`);
        error.id = result.id;
        error.response = result;
        error.raw = pending.lines;
        pending.reject(error);
      }
      return;
    }

    this.pending.lines.push(line);
  }

  async getSnapshot() {
    const [serverInfo, channels, clients] = await Promise.all([
      this.command("serverinfo").then((res) => res.records[0] || {}),
      this.command("channellist -topic -flags -voice -limits -icon").then((res) => res.records),
      this.command("clientlist -uid -away -voice -groups").then((res) => res.records)
    ]);

    return {
      server: normalizeServer(serverInfo),
      channels: normalizeChannels(channels),
      clients: normalizeClients(clients).filter((client) => client.type === "user")
    };
  }

  async sendTextMessage({ targetMode, target, message }) {
    const mode = Number(targetMode || 3);
    const targetId = Number(target || 0);
    const text = String(message || "").trim();
    if (!text) throw new Error("Message is empty.");
    await this.command(`sendtextmessage targetmode=${mode} target=${targetId} msg=${escapeTs3(text)}`);
  }

  async getClients() {
    const records = await this.command("clientlist -uid -away -voice -groups").then((res) => res.records);
    return normalizeClients(records);
  }

  async findClientByNickname(nickname) {
    const expected = String(nickname || "").trim();
    if (!expected) return null;
    const clients = (await this.getClients()).filter((client) => client.type === "user");
    return clients.find((client) => client.nickname === expected) ||
      clients.find((client) => isTs3AutoRenamedNickname(client.nickname, expected)) ||
      null;
  }

  async findChannelByName(name) {
    const expected = String(name || "").trim();
    if (!expected) return null;
    const records = await this.command("channellist -flags").then((res) => res.records);
    const channels = normalizeChannels(records);
    return channels.find((channel) => channel.name === expected) || null;
  }

  async getChannelById(id) {
    const channelId = Number(id || 0);
    if (!channelId) return null;
    const records = await this.command(`channelinfo cid=${channelId}`).then((res) => res.records);
    const channel = records[0];
    if (!channel) return null;
    return normalizeChannels([{ ...channel, cid: channelId }])[0] || null;
  }

  async getChannelAccessForClient(clientDatabaseId, channels) {
    const databaseId = Number(clientDatabaseId || 0);
    if (!databaseId) return new Map();

    const result = new Map();
    for (const channel of channels || []) {
      const channelId = Number(channel?.id || 0);
      if (!channelId) continue;
      result.set(channelId, await this.getChannelAccess(databaseId, channelId));
    }
    return result;
  }

  async getChannelAccess(clientDatabaseId, channelId) {
    const cacheKey = `${clientDatabaseId}:${channelId}`;
    const now = Date.now();
    const cached = this.channelAccessCache.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached.value;

    const names = [
      "i_channel_join_power",
      "i_channel_needed_join_power",
      "i_channel_subscribe_power",
      "i_channel_needed_subscribe_power"
    ];
    const values = {};
    for (const permissionName of names) {
      values[permissionName] = await this.getEffectivePermission(clientDatabaseId, channelId, permissionName);
    }

    const value = {
      known: true,
      canJoin: values.i_channel_join_power >= values.i_channel_needed_join_power,
      subscribed: values.i_channel_subscribe_power >= values.i_channel_needed_subscribe_power,
      joinPower: values.i_channel_join_power,
      neededJoinPower: values.i_channel_needed_join_power,
      subscribePower: values.i_channel_subscribe_power,
      neededSubscribePower: values.i_channel_needed_subscribe_power
    };
    this.channelAccessCache.set(cacheKey, { value, expiresAt: now + 8000 });
    return value;
  }

  async getEffectivePermission(clientDatabaseId, channelId, permissionName) {
    const response = await this.command(
      `permoverview cid=${Number(channelId)} cldbid=${Number(clientDatabaseId)} permsid=${escapeTs3(permissionName)}`
    );
    const record = response.records.find((item) => item.permsid === permissionName) || response.records[0] || {};
    const value = Number(record.permvalue);
    return Number.isFinite(value) ? value : 0;
  }
}

function normalizeServer(info) {
  return {
    name: info.virtualserver_name || "TeamSpeak Server",
    platform: info.virtualserver_platform || "",
    version: info.virtualserver_version || "",
    status: info.virtualserver_status || "",
    clientsOnline: Number(info.virtualserver_clientsonline || 0),
    maxClients: Number(info.virtualserver_maxclients || 0),
    channelsOnline: Number(info.virtualserver_channelsonline || 0),
    uptime: Number(info.virtualserver_uptime || 0)
  };
}

function normalizeChannels(channels) {
  return channels.map((channel) => ({
    id: Number(channel.cid || 0),
    parentId: Number(channel.pid || 0),
    order: Number(channel.channel_order || 0),
    name: channel.channel_name || "Unnamed Channel",
    topic: channel.channel_topic || "",
    clients: Number(channel.total_clients || 0),
    maxClients: Number(channel.channel_maxclients || 0),
    codec: channel.channel_codec || "",
    permanent: channel.channel_flag_permanent === "1",
    default: channel.channel_flag_default === "1",
    password: channel.channel_flag_password === "1"
  }));
}

function normalizeClients(clients) {
  return clients.map((client) => ({
    id: Number(client.clid || 0),
    channelId: Number(client.cid || 0),
    databaseId: Number(client.client_database_id || 0),
    uniqueId: client.client_unique_identifier || "",
    nickname: client.client_nickname || "Unknown",
    type: client.client_type === "1" ? "query" : "user",
    away: client.client_away === "1",
    inputMuted: client.client_input_muted === "1",
    outputMuted: client.client_output_muted === "1",
    talking: client.client_flag_talking === "1",
    serverGroups: client.client_servergroups || ""
  }));
}

function isTs3AutoRenamedNickname(actual, expected) {
  if (!actual || !expected || !actual.startsWith(expected)) return false;
  const suffix = actual.slice(expected.length);
  return /^[1-9]\d*$/.test(suffix);
}

module.exports = {
  Ts3QueryClient,
  escapeTs3,
  unescapeTs3,
  parseKeyValues
};
