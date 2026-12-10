const state = {
  ws: null,
  heartbeatTimer: null,
  reconnectTimer: null,
  reconnectAttempts: 0,
  reconnectInProgress: false,
  pageClosing: false,
  manualDisconnect: false,
  lastConnectionPayload: null,
  recoverVoiceAfterReconnect: false,
  connected: false,
  snapshot: null,
  config: {
    voiceRestartCooldownMs: 3500,
    voiceBannedCooldownMs: 60000,
    defaultChannelId: 0,
    defaultChannelName: "",
    iceServers: [],
    icePortRange: [40000, 40100]
  },
  selectedChannelId: 0,
  currentChannelId: 0,
  selectedClientId: 0,
  userSelectedChannel: false,
  pendingChannelPassword: null,
  contextClientId: 0,
  pendingVolumeClientId: 0,
  pendingVolumeOriginalDb: 0,
  volumePreviewTimer: null,
  voiceSettings: {
    noiseModel: null,
    noiseLevels: {
      deepfilternet: 1,
      gtcrn: 1
    }
  },
  deepFilter: {
    module: null,
    modelBytes: null,
    loading: null,
    error: null
  },
  gtcrn: {
    module: null,
    loading: null,
    error: null
  },
  voiceDetection: {
    threshold: -30,
    testing: false,
    timer: null,
    stream: null,
    audioContext: null,
    analyser: null,
    playbackGain: null,
    playbackDestination: null,
    playbackAudio: null,
    enhancerNode: null,
    usesVoiceStream: false,
    signalVisible: false,
    rightPeakX: 80,
    noiseFloorDb: null,
    meterCalibratingUntil: 0,
    meterVisible: false,
    meterAboveFloorFrames: 0,
    meterHoldUntil: 0
  },
  userVolumes: new Map(),
  chatScope: "server",
  logs: {
    server: [],
    channel: [],
    private: {}
  },
  privateTabs: new Map(),
  serverConnectionLogged: false,
  lastChannelNoticeId: 0,
  activeServerName: "未连接",
  voice: {
    active: false,
    starting: false,
    stopping: false,
    stopRequested: false,
    restartAfterStop: false,
    autoStartAttempted: false,
    inputMuted: false,
    outputMuted: false,
    sessionId: null,
    pc: null,
    stream: null,
    microphoneSource: null,
    enhancerNode: null,
    enhancerState: null,
    remoteAudio: null,
    speakingAnalyser: null,
    rawSpeakingAnalyser: null,
    rawAnalyserSink: null,
    speakingMonitorTimer: null,
    localTalking: false,
    gateNoiseFloorDb: null,
    gateCalibratingUntil: 0,
    gateOpen: false,
    gateHoldUntil: 0,
    enhancerGeneration: 0,
    voiceGateTesting: false,
    pendingCandidates: [],
    localIceCandidates: {},
    remoteIceCandidates: {},
    iceCandidateErrors: [],
    cooldownUntil: 0,
    cooldownTimer: null
  }
};

const els = {
  connectForm: document.querySelector("#connectForm"),
  connectionDialog: document.querySelector("#connectionDialog"),
  channelPasswordDialog: document.querySelector("#channelPasswordDialog"),
  channelPasswordForm: document.querySelector("#channelPasswordForm"),
  channelPasswordInput: document.querySelector("#channelPasswordInput"),
  channelPasswordChannelName: document.querySelector("#channelPasswordChannelName"),
  channelPasswordCancelButton: document.querySelector("#channelPasswordCancelButton"),
  volumeDialog: document.querySelector("#volumeDialog"),
  volumeForm: document.querySelector("#volumeForm"),
  volumeTitle: document.querySelector("#volumeTitle"),
  volumeSlider: document.querySelector("#volumeSlider"),
  volumeValue: document.querySelector("#volumeValue"),
  volumeWarning: document.querySelector("#volumeWarning"),
  volumeResetButton: document.querySelector("#volumeResetButton"),
  volumeCancelButton: document.querySelector("#volumeCancelButton"),
  voiceDetectionDialog: document.querySelector("#voiceDetectionDialog"),
  voiceDetectionMenuItem: document.querySelector("#voiceDetectionMenuItem"),
  voiceDetectionTestButton: document.querySelector("#voiceDetectionTestButton"),
  voiceDetectionApplyButton: document.querySelector("#voiceDetectionApplyButton"),
  voiceModelDeepFilter: document.querySelector("#voiceModelDeepFilter"),
  voiceModelGtcrn: document.querySelector("#voiceModelGtcrn"),
  voiceNoiseModelStatus: document.querySelector("#voiceNoiseModelStatus"),
  voiceNoiseLevel: document.querySelector("#voiceNoiseLevel"),
  voiceNoiseThumb: document.querySelector("#voiceNoiseThumb"),
  voiceNoiseLevelValue: document.querySelector("#voiceNoiseLevelValue"),
  voiceDetectionTestIndicator: document.querySelector("#voiceDetectionTestIndicator"),
  voiceGateThresholdMarker: document.querySelector("#voiceGateThresholdMarker"),
  voiceGateMeter: document.querySelector("#voiceGateMeter"),
  voiceDetectionScaleCanvas: document.querySelector("#voiceDetectionScaleCanvas"),
  voiceDetectionScaleTicks: document.querySelector("#voiceDetectionScaleTicks"),
  voiceDetectionScaleLabels: document.querySelector("#voiceDetectionScaleLabels"),
  voiceDetectionLeftPeak: document.querySelector("#voiceGateLeftPeak"),
  voiceDetectionRightPeak: document.querySelector("#voiceGateRightPeak"),
  voiceDetectionStatusMessage: document.querySelector("#voiceDetectionStatusMessage"),
  userContextMenu: document.querySelector("#userContextMenu"),
  selfContextMenu: document.querySelector("#selfContextMenu"),
  startTextChatMenuItem: document.querySelector("#startTextChatMenuItem"),
  adjustVolumeMenuItem: document.querySelector("#adjustVolumeMenuItem"),
  connectButton: document.querySelector("#connectButton"),
  disconnectButton: document.querySelector("#disconnectButton"),
  refreshButton: document.querySelector("#refreshButton"),
  microphoneMuteButton: document.querySelector("#microphoneMuteButton"),
  serverMuteButton: document.querySelector("#serverMuteButton"),
  dialogCloseButton: document.querySelector("#dialogCloseButton"),
  cancelButton: document.querySelector("#cancelButton"),
  moreButton: document.querySelector("#moreButton"),
  newTabButton: document.querySelector("#newTabButton"),
  advancedFields: document.querySelector("#advancedFields"),
  tree: document.querySelector("#tree"),
  statusDot: document.querySelector("#statusDot"),
  statusText: document.querySelector("#statusText"),
  bridgeText: document.querySelector("#bridgeText"),
  latencyText: document.querySelector("#latencyText"),
  serverInfo: document.querySelector("#serverInfo"),
  identityName: document.querySelector("#identityName"),
  chatLog: document.querySelector("#chatLog"),
  chatForm: document.querySelector("#chatForm"),
  chatInput: document.querySelector("#chatInput"),
  targetMode: document.querySelector("#targetMode"),
  targetId: document.querySelector("#targetId"),
  serverChatTab: document.querySelector("#serverChatTab"),
  channelChatTab: document.querySelector("#channelChatTab"),
  privateChatTabs: document.querySelector("#privateChatTabs"),
  serverTabName: document.querySelector("#serverTabName"),
  channelTabName: document.querySelector("#channelTabName"),
  host: document.querySelector("#host"),
  queryPort: document.querySelector("#queryPort"),
  serverPort: document.querySelector("#serverPort"),
  username: document.querySelector("#username"),
  password: document.querySelector("#password"),
  nickname: document.querySelector("#nickname")
};

function connectWebSocket() {
  if (state.ws && state.ws.readyState <= WebSocket.OPEN) return state.ws;

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  state.ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

  state.ws.addEventListener("open", () => {
    startWebSocketHeartbeat();
    if (state.reconnectInProgress && state.lastConnectionPayload) {
      state.reconnectInProgress = false;
      state.reconnectAttempts = 0;
      state.voice.autoStartAttempted = false;
      state.ws.send(JSON.stringify({ type: "connect", payload: state.lastConnectionPayload }));
      addChat("网页桥接连接已恢复，正在重新连接 TS3。", "system");
    } else {
      setStatus("idle");
    }
  });
  state.ws.addEventListener("message", (event) => handleServerMessage(JSON.parse(event.data)));
  state.ws.addEventListener("close", () => {
    stopWebSocketHeartbeat();
    const shouldRecover = !state.pageClosing && !state.manualDisconnect && Boolean(state.lastConnectionPayload);
    state.recoverVoiceAfterReconnect = Boolean(state.voice.sessionId || state.voice.active || state.voice.starting);
    state.connected = false;
    cleanupLocalVoice(false);
    setStatus("disconnected");
    setVoiceUi("off", "语音未启用");
    addChat(shouldRecover ? "网页桥接连接意外断开，正在自动恢复。" : "连接到网页桥接已断开", shouldRecover ? "system" : "error");
    if (shouldRecover) scheduleWebSocketReconnect();
  });
  state.ws.addEventListener("error", () => addChat("WebSocket 连接错误", "error"));

  return state.ws;
}

function scheduleWebSocketReconnect() {
  if (state.reconnectTimer || state.pageClosing || state.manualDisconnect || !state.lastConnectionPayload) return;
  state.reconnectInProgress = true;
  state.reconnectAttempts += 1;
  const delayMs = Math.min(8000, 500 * (2 ** Math.min(state.reconnectAttempts - 1, 4)));
  state.reconnectTimer = window.setTimeout(() => {
    state.reconnectTimer = null;
    if (!state.pageClosing && !state.manualDisconnect) connectWebSocket();
  }, delayMs);
}

function cancelWebSocketReconnect() {
  if (state.reconnectTimer) window.clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  state.reconnectInProgress = false;
  state.reconnectAttempts = 0;
}

function startWebSocketHeartbeat() {
  stopWebSocketHeartbeat();
  state.heartbeatTimer = window.setInterval(() => {
    if (state.ws?.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: "heartbeat" }));
    }
  }, 15000);
}

function stopWebSocketHeartbeat() {
  if (state.heartbeatTimer) {
    window.clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
}

function send(type, payload = {}) {
  const ws = connectWebSocket();
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, payload }));
    return;
  }
  ws.addEventListener("open", () => ws.send(JSON.stringify({ type, payload })), { once: true });
}

async function loadDefaults() {
  const response = await fetch("/api/defaults");
  const defaults = await response.json();
  els.host.value = defaults.host || "127.0.0.1";
  els.queryPort.value = defaults.queryPort || 10011;
  els.serverPort.value = defaults.serverPort || 9987;
  els.username.value = defaults.username || "serveradmin";
  els.nickname.value = defaults.nickname || "TeamSpeakUser";
  state.config.defaultChannelId = Number(defaults.defaultChannelId || 0);
  state.config.defaultChannelName = defaults.defaultChannelName || "";
  state.config.voiceRestartCooldownMs = Number(defaults.voiceRestartCooldownMs || 3500);
  state.config.voiceBannedCooldownMs = Number(defaults.voiceBannedCooldownMs || 60000);
  state.config.iceServers = Array.isArray(defaults.iceServers) ? defaults.iceServers : [];
  state.config.icePortRange = Array.isArray(defaults.icePortRange)
    ? defaults.icePortRange.map(Number)
    : [40000, 40100];
  if (defaults.hasPassword) {
    els.password.placeholder = "使用 .env 中的密码，或在此覆盖";
  }
}

function handleServerMessage(message) {
  const { type, payload } = message;

  if (type === "status") {
    setStatus(payload.state);
    return;
  }

  if (type === "snapshot") {
    state.snapshot = payload;
    state.activeServerName = payload.server.name || "TeamSpeak Server";
    if (Number(payload.webClient?.channelId || 0)) {
      state.currentChannelId = Number(payload.webClient.channelId);
      if (!state.userSelectedChannel) state.selectedChannelId = state.currentChannelId;
      noticeCurrentChannel(state.currentChannelId);
    }
    renderSnapshot(payload);
    if (state.connected && !state.serverConnectionLogged) {
      addServerLog(`已连接到服务器: ${state.activeServerName}`, "success");
      state.serverConnectionLogged = true;
    }
    maybeAutoStartVoice();
    return;
  }

  if (type === "clientStates") {
    applyLiveClientStates(payload.clients || []);
    return;
  }

  if (type === "event") {
    renderEvent(payload);
    return;
  }

  if (type === "messageSent") {
    const scope = scopeForTarget(payload.targetMode, payload.target);
    addChat(`你: ${payload.message}`, "normal", scope);
    return;
  }

  if (type === "voiceStarted") {
    setVoiceUi("starting", "等待麦克风授权");
    handleVoiceStarted(payload).catch((error) => {
      setVoiceUi("error", "语音启动失败");
      addChat(error.message, "error");
      stopVoiceBridge();
    });
    return;
  }

  if (type === "voiceSignal") {
    if (!isCurrentVoicePayload(payload)) return;
    handleVoiceSignal(payload).catch((error) => addChat(error.message, "error"));
    return;
  }

  if (type === "voiceStatus") {
    if (!isCurrentVoicePayload(payload)) return;
    handleVoiceStatus(payload);
    return;
  }

  if (type === "voiceStats") {
    if (!isCurrentVoicePayload(payload)) return;
    updateVoiceStats(payload);
    return;
  }

  if (type === "voiceMoved") {
    if (!isCurrentVoicePayload(payload)) return;
    state.selectedChannelId = Number(payload.channelId || state.selectedChannelId || 0);
    state.currentChannelId = Number(payload.channelId || state.currentChannelId || 0);
    state.selectedClientId = 0;
    if (state.snapshot) renderSnapshot(state.snapshot);
    setVoiceUi("on", "已切换频道");
    noticeCurrentChannel(payload.channelId, payload.channelName);
    addServerLog(`语音桥接已切换到频道 ${payload.channelName || payload.channelId}`, "success");
    send("refresh");
    return;
  }

  if (type === "channelJoinDenied") {
    const channel = payload.channelName || payload.channelId || "未知频道";
    setChatScope("server");
    addServerLog(`权限不足，无法加入频道“${channel}”。/ Permission denied: you cannot join channel “${channel}”.`, "error");
    return;
  }

  if (type === "voiceAdapterMessage") {
    if (!isCurrentVoicePayload(payload)) return;
    addChat(`Bridge: ${JSON.stringify(payload.message)}`, "system");
    return;
  }

  if (type === "voiceStopped") {
    const shouldRestart = Boolean(state.voice.restartAfterStop);
    cleanupLocalVoice(false);
    if (shouldRestart) {
      state.voice.autoStartAttempted = false;
      state.voice.restartAfterStop = false;
    }
    if (payload.reason === "start-failed" && payload.code === "TS3_CONNECT_BANNED") {
      state.voice.autoStartAttempted = false;
    }
    if (Number(payload.retryAfterMs || 0) > 0) {
      beginVoiceCooldown(Number(payload.retryAfterMs));
    } else if (payload.reason !== "start-failed") {
      beginVoiceCooldown(state.config.voiceRestartCooldownMs);
    }
    addChat("语音桥接已停止", "system");
    return;
  }

  if (type === "error") {
    if (String(payload.message || "").toLowerCase().includes("voice")) {
      setVoiceUi("error", "语音错误");
    }
    addChat(payload.message, "error");
  }
}

function isCurrentVoicePayload(payload) {
  const sessionId = payload?.sessionId;
  if (!sessionId || !state.voice.sessionId) return true;
  return sessionId === state.voice.sessionId;
}

function setStatus(status) {
  state.connected = status === "connected";
  els.statusDot.className = "status-dot";
  if (status === "connected") els.statusDot.classList.add("connected");
  if (status === "disconnected") els.statusDot.classList.add("disconnected");

  const labels = {
    idle: "未连接",
    connecting: "正在连接",
    connected: `连接为 ${els.nickname.value || "TeamSpeakUser"}`,
    disconnected: "未连接"
  };
  els.statusText.textContent = labels[status] || status;
  if (els.connectButton) els.connectButton.disabled = status === "connecting" || status === "connected";
  if (els.disconnectButton) els.disconnectButton.disabled = status !== "connected";
  if (els.refreshButton) els.refreshButton.disabled = status !== "connected";

  if (status === "connected") {
    setVoiceUi("off", "语音未启用");
    els.latencyText.textContent = "默认 (154 ms ± 1.1)";
  } else {
    els.latencyText.textContent = "";
  }
}

function renderSnapshot(snapshot) {
  ensureDefaultChannelSelected(snapshot);
  renderTree(snapshot);
  updateChannelTab(snapshot);
  renderPrivateChatTabs();
  applyChatScope();
  if (els.serverTabName) els.serverTabName.textContent = snapshot.server.name || "TeamSpeak Server";
}

function renderTree(snapshot) {
  els.tree.classList.remove("empty-state");
  els.tree.innerHTML = "";

  const serverRow = makeTreeRow({
    kind: "server",
    iconClass: "",
    name: snapshot.server.name || "TeamSpeak Server",
    depth: 0,
    leadingIcon: createServerListIcon(),
    onClick: () => {
      state.selectedClientId = 0;
      setChatScope("server");
      renderSnapshot(snapshot);
    }
  });
  els.tree.append(serverRow);

  const channelMap = new Map();
  for (const channel of snapshot.channels) {
    const list = channelMap.get(channel.parentId) || [];
    list.push(channel);
    channelMap.set(channel.parentId, list);
  }

  for (const [parentId, list] of channelMap) {
    channelMap.set(parentId, orderChannelsLikeTs3(list));
  }

  const clientsByChannel = new Map();
  for (const client of snapshot.clients) {
    const list = clientsByChannel.get(client.channelId) || [];
    list.push(client);
    clientsByChannel.set(client.channelId, list);
  }

  for (const list of clientsByChannel.values()) {
    list.sort((a, b) => a.nickname.localeCompare(b.nickname));
  }

  const renderChannel = (channel, depth) => {
    const row = makeTreeRow({
      kind: "channel",
      iconClass: "",
      name: channel.name,
      depth,
      selected: state.selectedChannelId === channel.id && !state.selectedClientId,
      onClick: () => selectTarget("channel", channel.id),
      onDblClick: () => enterChannel(channel.id),
      leadingIcon: createChannelSubscriptionIcon(channel),
      trailingIcon: channel.password ? createChannelPasswordLock() : null
    });
    els.tree.append(row);

    const clients = channel.access?.subscribed ? (clientsByChannel.get(channel.id) || []) : [];
    for (const client of clients) {
      const muted = client.inputMuted || client.outputMuted || client.away;
      const clientRow = makeTreeRow({
        kind: `client ${muted ? "client-muted" : ""}`,
        iconClass: "",
        name: client.nickname,
        depth: depth + 1,
      selected: state.selectedClientId === client.id,
      leadingIcon: createClientStatusIcon(client),
      dataClientId: client.id,
      onClick: () => selectTarget("client", client.id),
        onDblClick: () => openPrivateChat(client),
        onContextMenu: (event) => openUserContextMenu(client, event)
      });
      els.tree.append(clientRow);
    }

    const children = channelMap.get(channel.id) || [];
    for (const child of children) renderChannel(child, depth + 1);
  };

  const roots = channelMap.get(0) || [];
  for (const channel of roots) renderChannel(channel, 1);
}

function makeTreeRow({ kind, iconClass, name, depth, selected = false, onClick, onDblClick, onContextMenu, leadingIcon = null, trailingIcon = null, dataClientId = 0 }) {
  const row = document.createElement("div");
  row.className = `tree-row ${kind}${selected ? " selected" : ""}`;
  row.style.paddingLeft = `${4 + depth * 18}px`;
  if (Number(dataClientId || 0)) row.dataset.clientId = String(dataClientId);
  if (onClick) row.addEventListener("click", onClick);
  if (onDblClick) row.addEventListener("dblclick", onDblClick);
  if (onContextMenu) row.addEventListener("contextmenu", onContextMenu);

  const iconEl = leadingIcon || document.createElement("span");
  iconEl.classList.add("tree-icon");
  if (iconClass) iconEl.classList.add(iconClass);

  const nameEl = document.createElement("span");
  nameEl.textContent = name;

  row.append(iconEl, nameEl);
  if (trailingIcon) row.append(trailingIcon);
  return row;
}

function createChannelSubscriptionIcon(channel) {
  const icon = document.createElement("img");
  const subscribed = Boolean(channel.access?.subscribed);
  icon.className = "tree-icon channel-subscription-icon";
  if (channel.password) {
    icon.src = subscribed
      ? "/assets/ts3-channel-password-subscribed-original.svg"
      : "/assets/ts3-channel-password-unsubscribed-original.svg";
  } else {
    icon.src = subscribed
      ? "/assets/ts3-channel-subscribed-original.svg"
      : "/assets/ts3-channel-unsubscribed-original.svg";
  }
  icon.alt = subscribed ? "已订阅频道" : "未订阅频道";
  icon.title = subscribed ? "已订阅频道" : "未订阅频道";
  return icon;
}

function createServerListIcon() {
  const icon = document.createElement("img");
  icon.className = "tree-icon server-list-icon";
  icon.src = "/assets/ts3-server-list-original.svg";
  icon.alt = "服务器";
  return icon;
}

function createClientStatusIcon(client) {
  const icon = document.createElement("span");
  icon.className = "tree-icon client-status-icon";
  const image = document.createElement("img");
  icon.append(image);
  updateClientStatusIcon(icon, client);
  return icon;
}

function clientStatusAsset(client) {
  if (client.outputMuted) {
    return { src: "/assets/ts3-client-input-muted-original.svg", label: "服务器声音静音" };
  }
  if (client.inputMuted) {
    return { src: "/assets/ts3-client-output-muted-original.svg", label: "麦克风静音" };
  }
  return client.talking
    ? { src: "/assets/ts3-client-talking-original.svg", label: "正在说话" }
    : { src: "/assets/ts3-client-idle-original.svg", label: "未说话" };
}

function updateClientStatusIcon(icon, client) {
  const image = icon.querySelector("img") || document.createElement("img");
  const asset = clientStatusAsset(client);
  if (!image.parentElement) icon.append(image);
  if (image.dataset.asset !== asset.src) {
    image.src = asset.src;
    image.dataset.asset = asset.src;
  }
  image.alt = asset.label;
  image.title = asset.label;
}

function applyLiveClientStates(clients) {
  if (!state.snapshot) return;
  const sourceClients = Array.isArray(clients) ? clients : [];
  const localClientId = Number(state.snapshot.webClient?.id || 0);
  const hasLocalBridge = Boolean(localClientId && state.voice.sessionId);
  const nextClients = sourceClients.map((client) => (
    hasLocalBridge && Number(client.id) === localClientId
      ? {
          ...client,
          inputMuted: state.voice.inputMuted,
          outputMuted: state.voice.outputMuted,
          talking: !state.voice.inputMuted && Boolean(state.voice.localTalking)
        }
      : client
  ));
  const nextById = new Map(nextClients.map((client) => [Number(client.id), client]));
  const subscribedChannelIds = new Set(
    state.snapshot.channels
      .filter((channel) => channel.access?.subscribed)
      .map((channel) => Number(channel.id))
  );
  const visibleClients = nextClients.filter((client) => subscribedChannelIds.has(Number(client.channelId)));
  const existingRows = [...els.tree.querySelectorAll(".tree-row.client[data-client-id]")];

  if (existingRows.length !== visibleClients.length || existingRows.some((row) => !nextById.has(Number(row.dataset.clientId)))) {
    state.snapshot = { ...state.snapshot, clients: nextClients };
    renderSnapshot(state.snapshot);
    return;
  }

  state.snapshot = { ...state.snapshot, clients: nextClients };
  for (const row of existingRows) {
    const client = nextById.get(Number(row.dataset.clientId));
    if (!client) continue;
    const oldIcon = row.firstElementChild;
    if (oldIcon?.classList.contains("client-status-icon")) {
      updateClientStatusIcon(oldIcon, client);
    } else {
      const nextIcon = createClientStatusIcon(client);
      if (oldIcon) row.replaceChild(nextIcon, oldIcon);
      else row.prepend(nextIcon);
    }
    row.classList.toggle("client-muted", Boolean(client.inputMuted || client.outputMuted || client.away));
  }
  renderPrivateChatTabs();
}

function orderChannelsLikeTs3(channels) {
  const byPreviousChannel = new Map();
  for (const channel of channels) {
    const previousId = Number(channel.order || 0);
    const entries = byPreviousChannel.get(previousId) || [];
    entries.push(channel);
    byPreviousChannel.set(previousId, entries);
  }
  for (const entries of byPreviousChannel.values()) {
    entries.sort((left, right) => left.id - right.id);
  }

  const ordered = [];
  const visited = new Set();
  const appendAfter = (previousId) => {
    for (const channel of byPreviousChannel.get(previousId) || []) {
      if (visited.has(channel.id)) continue;
      visited.add(channel.id);
      ordered.push(channel);
      appendAfter(channel.id);
    }
  };

  appendAfter(0);
  for (const channel of [...channels].sort((left, right) => left.id - right.id)) {
    if (visited.has(channel.id)) continue;
    visited.add(channel.id);
    ordered.push(channel);
    appendAfter(channel.id);
  }
  return ordered;
}

function createChannelPasswordLock() {
  const icon = document.createElement("img");
  icon.classList.add("channel-password-lock");
  icon.src = "/assets/ts3-channel-password-lock-original.svg";
  icon.alt = "频道有密码";
  icon.title = "频道有密码";
  icon.setAttribute("aria-label", "频道有密码");
  return icon;
}

function selectTarget(kind, id) {
  if (!state.snapshot) return;

  if (kind === "channel") {
    state.selectedChannelId = id;
    state.selectedClientId = 0;
  }

  if (kind === "client") {
    const client = state.snapshot.clients.find((item) => item.id === id);
    state.selectedClientId = id;
    state.selectedChannelId = client?.channelId || 0;
  }

  renderSnapshot(state.snapshot);
}

function openPrivateChat(client) {
  const clientId = Number(client?.id || 0);
  if (!clientId) return;

  state.privateTabs.set(clientId, {
    id: clientId,
    nickname: client.nickname || clientName(clientId)
  });
  privateLog(clientId);
  state.selectedClientId = clientId;
  state.selectedChannelId = Number(client.channelId || 0);
  setChatScope(privateScope(clientId));
  renderSnapshot(state.snapshot);
}

function openUserContextMenu(client, event) {
  event.preventDefault();
  state.contextClientId = Number(client?.id || 0);
  if (!state.contextClientId) return;
  if (state.contextClientId === Number(state.snapshot?.webClient?.id || 0)) {
    openSelfContextMenu(event);
    return;
  }
  if (!els.userContextMenu) return;
  closeSelfContextMenu();

  const maxLeft = Math.max(4, window.innerWidth - 180);
  const maxTop = Math.max(4, window.innerHeight - 80);
  els.userContextMenu.style.left = `${Math.min(event.clientX, maxLeft)}px`;
  els.userContextMenu.style.top = `${Math.min(event.clientY, maxTop)}px`;
  els.userContextMenu.hidden = false;
}

function closeUserContextMenu() {
  if (els.userContextMenu) els.userContextMenu.hidden = true;
}

function openSelfContextMenu(event) {
  if (!els.selfContextMenu) return;
  closeUserContextMenu();
  const maxLeft = Math.max(4, window.innerWidth - 156);
  const maxTop = Math.max(4, window.innerHeight - 50);
  els.selfContextMenu.style.left = `${Math.min(event.clientX, maxLeft)}px`;
  els.selfContextMenu.style.top = `${Math.min(event.clientY, maxTop)}px`;
  els.selfContextMenu.hidden = false;
}

function closeSelfContextMenu() {
  if (els.selfContextMenu) els.selfContextMenu.hidden = true;
}

function contextClient() {
  return state.snapshot?.clients?.find((client) => client.id === state.contextClientId) || null;
}

function openVolumeDialog(client) {
  const clientId = Number(client?.id || 0);
  if (!clientId) return;
  state.pendingVolumeClientId = clientId;
  const value = Number(state.userVolumes.get(clientId) || 0);
  state.pendingVolumeOriginalDb = value;
  els.volumeTitle.textContent = `音量 - ${client.nickname || clientName(clientId)}`;
  els.volumeSlider.value = String(value);
  updateVolumePreview();
  els.volumeDialog.hidden = false;
  els.volumeSlider.focus();
}

function closeVolumeDialog() {
  if (state.volumePreviewTimer) {
    clearTimeout(state.volumePreviewTimer);
    state.volumePreviewTimer = null;
  }
  state.pendingVolumeClientId = 0;
  state.pendingVolumeOriginalDb = 0;
  els.volumeDialog.hidden = true;
}

function updateVolumePreview() {
  const value = Number(els.volumeSlider.value || 0);
  els.volumeValue.value = `${value >= 0 ? "+" : ""}${value.toFixed(1)} dB`;
  els.volumeValue.textContent = els.volumeValue.value;
  els.volumeValue.classList.toggle("volume-positive", value > 0);
  els.volumeValue.classList.toggle("volume-negative", value < 0);
  els.volumeWarning.textContent = value > 6
    ? "选择高于 +6 dB 的值会造成失真，请谨慎使用。"
    : value > 0
      ? "0 到 +6 dB 可能会造成轻微削波。"
      : "负值可降低音量，避免削波。";
}

function applyUserVolume(clientId, value) {
  if (!clientId) return;
  const normalized = Math.max(-20, Math.min(20, Number(value || 0)));
  if (state.userVolumes.get(clientId) === normalized) return;
  state.userVolumes.set(clientId, normalized);
  send("clientVolume", { clientId, volumeDb: normalized });
}

function flushVolumePreview() {
  if (state.volumePreviewTimer) {
    clearTimeout(state.volumePreviewTimer);
    state.volumePreviewTimer = null;
  }
  applyUserVolume(Number(state.pendingVolumeClientId || 0), Number(els.volumeSlider.value || 0));
}

function queueVolumePreview() {
  updateVolumePreview();
  if (state.volumePreviewTimer) return;
  state.volumePreviewTimer = setTimeout(() => {
    state.volumePreviewTimer = null;
    flushVolumePreview();
  }, 35);
}

function saveUserVolume() {
  flushVolumePreview();
  closeVolumeDialog();
}

function cancelVolumeDialog() {
  const clientId = Number(state.pendingVolumeClientId || 0);
  const originalValue = Number(state.pendingVolumeOriginalDb || 0);
  if (state.volumePreviewTimer) {
    clearTimeout(state.volumePreviewTimer);
    state.volumePreviewTimer = null;
  }
  applyUserVolume(clientId, originalValue);
  closeVolumeDialog();
}

const VOICE_GATE_MIN_DB = -50;
const VOICE_GATE_MAX_DB = 50;
const VOICE_GATE_TRACK_START = 80;
const VOICE_GATE_TRACK_END = 950;
const VOICE_GATE_TRACK_WIDTH = VOICE_GATE_TRACK_END - VOICE_GATE_TRACK_START;
const VOICE_GATE_MARKER_WIDTH = 60;

function clampVoiceGate(value) {
  return Math.max(VOICE_GATE_MIN_DB, Math.min(VOICE_GATE_MAX_DB, Number(value || 0)));
}

function voiceGateValueToX(value) {
  return VOICE_GATE_TRACK_START + ((clampVoiceGate(value) - VOICE_GATE_MIN_DB) / 100) * VOICE_GATE_TRACK_WIDTH;
}

function voiceGateXToValue(value) {
  return VOICE_GATE_MIN_DB + ((value - VOICE_GATE_TRACK_START) / VOICE_GATE_TRACK_WIDTH) * 100;
}

function setVoiceGateByValue(value, applyGate = true) {
  const threshold = clampVoiceGate(value);
  state.voiceDetection.threshold = threshold;
  const marker = els.voiceGateThresholdMarker;
  if (marker) {
    marker.style.left = `${Math.round(voiceGateValueToX(threshold) - VOICE_GATE_MARKER_WIDTH / 2)}px`;
    marker.dataset.value = threshold.toFixed(1);
    marker.setAttribute("aria-valuenow", threshold.toFixed(1));
  }
  if (applyGate) updateLocalSpeakingIndicator();
  if (state.voiceDetection.testing) updateTestPlaybackGate(readMicrophoneLevelDb(state.voiceDetection.analyser));
}

function updateNoiseSuppressionUi() {
  const model = state.voiceSettings.noiseModel;
  const level = Math.max(0, Math.min(3, Number(state.voiceSettings.noiseLevels[model] ?? 1)));
  if (els.voiceModelDeepFilter) els.voiceModelDeepFilter.checked = model === "deepfilternet";
  if (els.voiceModelGtcrn) els.voiceModelGtcrn.checked = model === "gtcrn";
  if (els.voiceNoiseLevel) {
    els.voiceNoiseLevel.value = String(level);
    els.voiceNoiseLevel.disabled = !model;
  }
  if (els.voiceNoiseThumb) {
    const firstCenter = 31;
    const lastCenter = 458;
    const center = Math.round(firstCenter + ((lastCenter - firstCenter) * level) / 3);
    els.voiceNoiseThumb.style.left = `${center - 5}px`;
    els.voiceNoiseThumb.style.opacity = model ? "1" : "0.45";
  }
  if (els.voiceNoiseLevelValue) els.voiceNoiseLevelValue.textContent = String(level + 1);
  if (!els.voiceNoiseModelStatus) return;
  const enhancerState = state.voice.enhancerState;
  els.voiceNoiseModelStatus.classList.toggle("loading", enhancerState === "loading");
  els.voiceNoiseModelStatus.classList.toggle("error", enhancerState === "unavailable");
  if (enhancerState === "loading") {
    els.voiceNoiseModelStatus.textContent = `正在加载 ${model === "gtcrn" ? "自研模型" : "DeepFilterNet"}（${level + 1}/4）...`;
  } else if (enhancerState === "unavailable") {
    els.voiceNoiseModelStatus.textContent = "模型不可用，已使用原始麦克风";
  } else if (model === "deepfilternet") {
    els.voiceNoiseModelStatus.textContent = `DeepFilterNet · ${level + 1}/4`;
  } else if (model === "gtcrn") {
    els.voiceNoiseModelStatus.textContent = `自研模型 · ${level + 1}/4`;
  } else {
    els.voiceNoiseModelStatus.textContent = "未启用降噪";
  }
}

async function loadDeepFilterRuntime() {
  if (state.deepFilter.module && state.deepFilter.modelBytes) return state.deepFilter;
  if (state.deepFilter.loading) return state.deepFilter.loading;

  state.deepFilter.loading = (async () => {
    const runtime = await import("/assets/deepfilternet/deep_filter.js");
    await runtime.default();
    const response = await fetch("/assets/deepfilternet/DeepFilterNet3_onnx.tar.gz", { cache: "force-cache" });
    if (!response.ok) throw new Error(`DeepFilterNet model download failed (${response.status}).`);
    state.deepFilter.module = runtime;
    state.deepFilter.modelBytes = new Uint8Array(await response.arrayBuffer());
    state.deepFilter.error = null;
    return state.deepFilter;
  })().catch((error) => {
    state.deepFilter.error = error;
    throw error;
  }).finally(() => {
    state.deepFilter.loading = null;
  });

  return state.deepFilter.loading;
}

function appendAudioSamples(existing, next) {
  const merged = new Float32Array(existing.length + next.length);
  merged.set(existing);
  merged.set(next, existing.length);
  return merged;
}

async function createDeepFilterProcessor(audioContext, level) {
  if (Math.abs(audioContext.sampleRate - 48000) > 1) {
    throw new Error(`DeepFilterNet requires 48 kHz audio; this browser opened ${audioContext.sampleRate} Hz.`);
  }
  const runtime = await loadDeepFilterRuntime();
  const attenuationLimits = [6, 12, 18, 24];
  const postFilterBetas = [0, 0, 0.005, 0.01];
  let intensity = Math.max(0, Math.min(3, Number(level || 0)));
  const pointer = runtime.module.df_create(runtime.modelBytes, attenuationLimits[intensity]);
  function setLevel(nextLevel) {
    intensity = Math.max(0, Math.min(3, Number(nextLevel || 0)));
    runtime.module.df_set_atten_lim(pointer, attenuationLimits[intensity]);
    runtime.module.df_set_post_filter_beta(pointer, postFilterBetas[intensity]);
  }
  setLevel(intensity);
  const frameLength = runtime.module.df_get_frame_length(pointer);
  if (!frameLength) throw new Error("DeepFilterNet did not provide a valid frame size.");

  let pendingInput = new Float32Array(0);
  // Keep one complete DF frame queued so a 1024-sample Web Audio callback never
  // ends with a short zero-filled gap when the model works in 480-sample frames.
  let pendingOutput = new Float32Array(frameLength);
  const node = audioContext.createScriptProcessor(1024, 1, 1);
  node.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const output = event.outputBuffer.getChannelData(0);
    pendingInput = appendAudioSamples(pendingInput, input);
    while (pendingInput.length >= frameLength) {
      const frame = pendingInput.slice(0, frameLength);
      pendingInput = pendingInput.slice(frameLength);
      const enhanced = runtime.module.df_process_frame(pointer, frame).slice();
      pendingOutput = appendAudioSamples(pendingOutput, enhanced);
    }
    output.fill(0);
    const count = Math.min(output.length, pendingOutput.length);
    if (count) output.set(pendingOutput.subarray(0, count));
    pendingOutput = pendingOutput.slice(count);
  };
  return {
    kind: "deepfilternet",
    node,
    pointer,
    runtime: runtime.module,
    setLevel,
    dispose() {
      node.onaudioprocess = null;
      try { node.disconnect(); } catch {}
      try { runtime.module.df_free(pointer); } catch {}
    }
  };
}

function disposeEnhancerProcessor(processor) {
  if (!processor) return;
  if (typeof processor.dispose === "function") {
    processor.dispose();
    return;
  }
  processor.node.onaudioprocess = null;
  try { processor.node.disconnect(); } catch {}
}

async function createSelectedNoiseProcessor(audioContext) {
  const model = state.voiceSettings.noiseModel;
  const level = Math.max(0, Math.min(3, Number(state.voiceSettings.noiseLevels[model] ?? 1)));
  if (model === "deepfilternet") {
    return createDeepFilterProcessor(audioContext, level);
  }
  if (model === "gtcrn") {
    if (!window.TeamSpeakGtcrn) throw new Error("自研模型浏览器运行时不可用。");
    return window.TeamSpeakGtcrn.createProcessor(audioContext, level);
  }
  return null;
}

async function configureMicrophoneAudioChain() {
  const generation = ++state.voice.enhancerGeneration;
  const { audioContext, microphoneSource, microphoneMuteGain, speakingAnalyser, enhancerNode } = state.voice;
  if (!audioContext || !microphoneSource || !microphoneMuteGain || !speakingAnalyser) {
    updateNoiseSuppressionUi();
    return;
  }

  try { microphoneSource.disconnect(speakingAnalyser); } catch {}
  if (enhancerNode) {
    try { microphoneSource.disconnect(enhancerNode.node); } catch {}
    try { enhancerNode.node.disconnect(speakingAnalyser); } catch {}
  }
  try { speakingAnalyser.disconnect(microphoneMuteGain); } catch {}
  disposeEnhancerProcessor(enhancerNode);
  state.voice.enhancerNode = null;
  state.voice.enhancerState = null;

  let outputNode = microphoneSource;
  const selectedModel = state.voiceSettings.noiseModel;
  if (selectedModel) {
    state.voice.enhancerState = "loading";
    updateNoiseSuppressionUi();
    try {
      const enhancer = await createSelectedNoiseProcessor(audioContext);
      if (generation !== state.voice.enhancerGeneration || selectedModel !== state.voiceSettings.noiseModel) {
        disposeEnhancerProcessor(enhancer);
        return;
      }
      microphoneSource.connect(enhancer.node);
      state.voice.enhancerNode = enhancer;
      state.voice.enhancerState = enhancer.kind;
      outputNode = enhancer.node;
    } catch (error) {
      if (generation !== state.voice.enhancerGeneration) return;
      state.voice.enhancerState = "unavailable";
      addChat(`${selectedModel === "gtcrn" ? "自研模型" : "DeepFilterNet"} 不可用，已改用原始麦克风：${error.message || String(error)}`, "error");
    }
  }
  outputNode.connect(speakingAnalyser);
  speakingAnalyser.connect(microphoneMuteGain);
  updateNoiseSuppressionUi();
}

async function applyNoiseSuppressionSettings() {
  updateNoiseSuppressionUi();
  await configureMicrophoneAudioChain();
  state.voice.gateNoiseFloorDb = null;
  state.voice.gateCalibratingUntil = Date.now() + 700;
  state.voice.gateOpen = false;
  state.voice.gateHoldUntil = 0;
  updateLocalSpeakingIndicator();
}

function initializeVoiceDetectionScale() {
  const ticks = els.voiceDetectionScaleTicks;
  const labels = els.voiceDetectionScaleLabels;
  if (!ticks || !labels || ticks.childElementCount) return;
  const namespace = "http://www.w3.org/2000/svg";
  for (let index = 0; index <= 50; index += 1) {
    const x = Math.round(VOICE_GATE_TRACK_START + index * (VOICE_GATE_TRACK_WIDTH / 50));
    const line = document.createElementNS(namespace, "line");
    const major = index % 5 === 0;
    line.setAttribute("x1", String(x));
    line.setAttribute("x2", String(x));
    line.setAttribute("y1", String(major ? 14 : 17));
    line.setAttribute("y2", String(major ? 28 : 25));
    ticks.append(line);
  }
  for (let value = VOICE_GATE_MIN_DB; value <= VOICE_GATE_MAX_DB; value += 10) {
    const text = document.createElementNS(namespace, "text");
    text.setAttribute("x", voiceGateValueToX(value).toFixed(1));
    text.setAttribute("y", "10");
    text.textContent = String(value);
    labels.append(text);
  }
}

function bindVoiceGateInteractions() {
  const marker = els.voiceGateThresholdMarker;
  const canvas = els.voiceDetectionScaleCanvas;
  if (!marker || !canvas || marker.dataset.bound) return;
  marker.dataset.bound = "true";
  let dragging = false;
  const pointerValue = (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(VOICE_GATE_TRACK_START, Math.min(VOICE_GATE_TRACK_END, event.clientX - rect.left));
    return voiceGateXToValue(x);
  };
  marker.addEventListener("pointerdown", (event) => {
    dragging = true;
    marker.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  marker.addEventListener("pointermove", (event) => {
    if (dragging) setVoiceGateByValue(pointerValue(event));
  });
  marker.addEventListener("pointerup", (event) => {
    dragging = false;
    if (marker.hasPointerCapture(event.pointerId)) marker.releasePointerCapture(event.pointerId);
  });
  marker.addEventListener("pointercancel", () => { dragging = false; });
  canvas.addEventListener("pointerdown", (event) => {
    if (event.target.closest("#voiceGateThresholdMarker")) return;
    setVoiceGateByValue(pointerValue(event));
  });
  marker.addEventListener("keydown", (event) => {
    const current = Number(marker.dataset.value || "-30");
    if (event.key === "ArrowLeft") setVoiceGateByValue(current - 1);
    else if (event.key === "ArrowRight") setVoiceGateByValue(current + 1);
    else if (event.key === "Home") setVoiceGateByValue(VOICE_GATE_MIN_DB);
    else if (event.key === "End") setVoiceGateByValue(VOICE_GATE_MAX_DB);
    else return;
    event.preventDefault();
  });
}

function updateVoiceDetectionUi(levelDb = VOICE_GATE_MIN_DB, meterFloorDb = VOICE_GATE_MIN_DB) {
  initializeVoiceDetectionScale();
  bindVoiceGateInteractions();
  setVoiceGateByValue(state.voiceDetection.threshold, false);
  updateVoiceDetectionLevel(levelDb, meterFloorDb);
  const testing = state.voiceDetection.testing;
  els.voiceDetectionTestIndicator?.classList.toggle("active", testing);
  els.voiceDetectionTestButton?.classList.toggle("testing", testing);
  if (els.voiceDetectionTestButton) els.voiceDetectionTestButton.textContent = testing ? "停止测试" : "开始测试";
  if (els.voiceDetectionStatusMessage) {
    const calibrating = testing && Date.now() < state.voiceDetection.meterCalibratingUntil;
    els.voiceDetectionStatusMessage.textContent = testing
      ? (calibrating ? "正在校准环境底噪..." : "清晰地讲话并调整音量水平。")
      : "";
  }
}

function updateVoiceDetectionLevel(levelDb, meterFloorDb = VOICE_GATE_MIN_DB) {
  const detection = state.voiceDetection;
  const endX = voiceGateValueToX(levelDb);
  const width = Math.max(0, endX - VOICE_GATE_TRACK_START);
  const visible = detection.testing && detection.meterVisible && width >= 2;
  if (els.voiceGateMeter) {
    els.voiceGateMeter.style.display = visible ? "block" : "none";
    els.voiceGateMeter.style.width = `${Math.round(width)}px`;
  }
  if (els.voiceDetectionLeftPeak) {
    els.voiceDetectionLeftPeak.style.display = detection.testing ? "block" : "none";
    els.voiceDetectionLeftPeak.style.left = `${VOICE_GATE_TRACK_START}px`;
  }
  if (visible) {
    if (!detection.signalVisible || endX > detection.rightPeakX) detection.rightPeakX = endX;
    if (els.voiceDetectionRightPeak) {
      els.voiceDetectionRightPeak.style.display = "block";
      els.voiceDetectionRightPeak.style.left = `${Math.round(detection.rightPeakX)}px`;
    }
  }
  detection.signalVisible = visible;
  if ((!detection.testing || !visible) && els.voiceDetectionRightPeak) {
    els.voiceDetectionRightPeak.style.display = "none";
  }
}

function openVoiceDetectionDialog() {
  closeSelfContextMenu();
  updateVoiceDetectionUi();
  updateNoiseSuppressionUi();
  els.voiceDetectionDialog.hidden = false;
}

function closeVoiceDetectionDialog() {
  stopVoiceDetectionTest();
  els.voiceDetectionDialog.hidden = true;
}

async function startVoiceDetectionTest() {
  const detection = state.voiceDetection;
  if (detection.testing) {
    stopVoiceDetectionTest();
    return;
  }

  try {
    if (state.voice.speakingAnalyser) {
      detection.analyser = state.voice.rawSpeakingAnalyser || state.voice.speakingAnalyser;
      detection.usesVoiceStream = true;
      if (!state.voice.speakingAnalyser || !state.voice.audioContext) {
        throw new Error("Processed microphone source is unavailable");
      }
      detection.playbackGain = state.voice.audioContext.createGain();
      detection.playbackDestination = state.voice.audioContext.createMediaStreamDestination();
      detection.playbackGain.gain.value = 0;
      state.voice.speakingAnalyser.connect(detection.playbackGain).connect(detection.playbackDestination);
      detection.playbackAudio = new Audio();
      detection.playbackAudio.autoplay = true;
      detection.playbackAudio.playsInline = true;
      detection.playbackAudio.volume = 0.7;
      detection.playbackAudio.srcObject = detection.playbackDestination.stream;
      await detection.playbackAudio.play();
      state.voice.voiceGateTesting = true;
      updateLocalSpeakingIndicator();
    } else {
      detection.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: true
        },
        video: false
      });
      detection.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
      const source = detection.audioContext.createMediaStreamSource(detection.stream);
      detection.analyser = detection.audioContext.createAnalyser();
      detection.analyser.fftSize = 512;
      detection.analyser.smoothingTimeConstant = 0;
      let testOutputNode = source;
      if (state.voiceSettings.noiseModel) {
        try {
          detection.enhancerNode = await createSelectedNoiseProcessor(detection.audioContext);
          source.connect(detection.enhancerNode.node);
          testOutputNode = detection.enhancerNode.node;
        } catch (error) {
          addChat(`Noise model unavailable for voice test: ${error.message || String(error)}`, "error");
        }
      }
      // The meter deliberately observes the raw microphone so short keyboard
      // and mouse impulses remain visible. Playback still uses the processed path.
      source.connect(detection.analyser);
      detection.playbackGain = detection.audioContext.createGain();
      detection.playbackDestination = detection.audioContext.createMediaStreamDestination();
      detection.playbackGain.gain.value = 0;
      testOutputNode.connect(detection.playbackGain).connect(detection.playbackDestination);
      detection.playbackAudio = new Audio();
      detection.playbackAudio.autoplay = true;
      detection.playbackAudio.playsInline = true;
      detection.playbackAudio.volume = 0.7;
      detection.playbackAudio.srcObject = detection.playbackDestination.stream;
      await detection.audioContext.resume().catch(() => null);
      await detection.playbackAudio.play();
    }
    detection.testing = true;
    detection.noiseFloorDb = null;
    detection.meterCalibratingUntil = Date.now() + 700;
    detection.meterHoldUntil = 0;
    detection.timer = window.setInterval(updateVoiceDetectionMeter, 20);
    updateVoiceDetectionMeter();
  } catch (error) {
    addChat(`无法启动语音检测：${error.message || String(error)}`, "error");
    stopVoiceDetectionTest();
  }
}

function stopVoiceDetectionTest() {
  const detection = state.voiceDetection;
  if (detection.timer) clearInterval(detection.timer);
  if (detection.playbackAudio) {
    detection.playbackAudio.pause();
    detection.playbackAudio.srcObject = null;
  }
  if (detection.usesVoiceStream && detection.playbackGain && state.voice.speakingAnalyser) {
    state.voice.speakingAnalyser.disconnect(detection.playbackGain);
  }
  detection.playbackGain?.disconnect();
  disposeEnhancerProcessor(detection.enhancerNode);
  if (detection.stream) {
    for (const track of detection.stream.getTracks()) track.stop();
  }
  detection.audioContext?.close().catch(() => null);
  const usedVoiceStream = detection.usesVoiceStream;
  state.voiceDetection = {
    ...detection,
    testing: false,
    timer: null,
    stream: null,
    audioContext: null,
    analyser: null,
    playbackGain: null,
    playbackDestination: null,
    playbackAudio: null,
    enhancerNode: null,
    usesVoiceStream: false,
    signalVisible: false,
    rightPeakX: VOICE_GATE_TRACK_START,
    noiseFloorDb: null,
    meterCalibratingUntil: 0,
    meterVisible: false,
    meterAboveFloorFrames: 0,
    meterHoldUntil: 0
  };
  if (usedVoiceStream) {
    state.voice.voiceGateTesting = false;
    updateLocalSpeakingIndicator();
  }
  updateVoiceDetectionUi();
}

function readMicrophoneLevelDb(analyser) {
  if (!analyser) return -50;
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  const rms = Math.sqrt(energy / samples.length);
  const dbFs = 20 * Math.log10(Math.max(rms, 0.0000001));
  return dbFs < -79 ? VOICE_GATE_MIN_DB : clampVoiceGate(dbFs + 30);
}

function updateVoiceDetectionMeter() {
  const detection = state.voiceDetection;
  const levelDb = readMicrophoneLevelDb(detection.analyser);
  const calibrating = Date.now() < detection.meterCalibratingUntil;
  if (detection.noiseFloorDb === null || calibrating) {
    detection.noiseFloorDb = detection.noiseFloorDb === null
      ? levelDb
      : detection.noiseFloorDb * 0.78 + levelDb * 0.22;
  } else if (levelDb < detection.noiseFloorDb + 2) {
    detection.noiseFloorDb = detection.noiseFloorDb * 0.97 + levelDb * 0.03;
  }
  const meterFloorDb = calibrating
    ? VOICE_GATE_MAX_DB + 1
    : Math.max(VOICE_GATE_MIN_DB, Number(detection.noiseFloorDb || VOICE_GATE_MIN_DB) + 8);
  const meterCloseDb = Math.max(VOICE_GATE_MIN_DB, meterFloorDb - 3);
  const impulseFloorDb = Math.max(VOICE_GATE_MIN_DB, Number(detection.noiseFloorDb || VOICE_GATE_MIN_DB) + 14);
  const now = Date.now();
  if (calibrating) {
    detection.meterVisible = false;
    detection.meterAboveFloorFrames = 0;
    detection.meterHoldUntil = 0;
  } else if (detection.meterVisible) {
    if (levelDb >= meterFloorDb) detection.meterHoldUntil = now + 180;
    if (now >= detection.meterHoldUntil && levelDb < meterCloseDb) detection.meterVisible = false;
  } else if (levelDb >= impulseFloorDb) {
    detection.meterVisible = true;
    detection.meterAboveFloorFrames = 0;
    detection.meterHoldUntil = now + 180;
  } else if (levelDb >= meterFloorDb) {
    detection.meterAboveFloorFrames += 1;
    if (detection.meterAboveFloorFrames >= 2) {
      detection.meterVisible = true;
      detection.meterHoldUntil = now + 180;
    }
  } else {
    detection.meterAboveFloorFrames = 0;
  }
  updateTestPlaybackGate(levelDb);
  updateVoiceDetectionUi(levelDb, meterFloorDb);
}

function updateTestPlaybackGate(levelDb) {
  const detection = state.voiceDetection;
  const gain = detection.playbackGain;
  if (!gain) return;
  const open = !state.voice.inputMuted &&
    detection.meterVisible &&
    levelDb >= Number(detection.threshold ?? -30);
  const audioContext = detection.usesVoiceStream ? state.voice.audioContext : detection.audioContext;
  if (!audioContext) {
    gain.gain.value = open ? 1 : 0;
    return;
  }
  const now = audioContext.currentTime;
  gain.gain.cancelScheduledValues(now);
  gain.gain.setTargetAtTime(open ? 1 : 0, now, open ? 0.006 : 0.025);
}

async function enterChannel(channelId) {
  if (!state.snapshot) return;
  const id = Number(channelId || 0);
  if (!id) return;
  const channel = state.snapshot.channels.find((item) => item.id === id);
  if (!channel) return;
  if (!channel.access?.known) {
    addChat("正在读取 Guest 的频道权限，请稍后再试。", "system");
    return;
  }
  if (!channel.access.canJoin) {
    setChatScope("server");
    addServerLog(`权限不足，无法加入频道“${channel.name}”。/ Permission denied: you cannot join channel “${channel.name}”.`, "error");
    return;
  }
  const channelPassword = channel.password ? await requestChannelPassword(channel) : "";
  if (channel.password && channelPassword === null) return;

  state.selectedChannelId = id;
  state.selectedClientId = 0;
  state.userSelectedChannel = true;
  renderSnapshot(state.snapshot);

  if (state.voice.stopping) {
    state.voice.restartAfterStop = true;
    return;
  }

  if (state.voice.sessionId || state.voice.active || state.voice.starting) {
    setVoiceUi("starting", "正在切换频道");
    addChat("正在切换 TS3 桥接客户端频道...", "system");
    send("voiceMove", {
      sessionId: state.voice.sessionId,
      channelId: id,
      channelPassword
    });
    return;
  }

  state.voice.autoStartAttempted = false;
  maybeAutoStartVoice();
}

function requestChannelPassword(channel) {
  return new Promise((resolve) => {
    state.pendingChannelPassword = resolve;
    els.channelPasswordChannelName.textContent = channel.name;
    els.channelPasswordInput.value = "";
    els.channelPasswordDialog.hidden = false;
    els.channelPasswordInput.focus();
  });
}

function settleChannelPassword(value) {
  const resolve = state.pendingChannelPassword;
  state.pendingChannelPassword = null;
  els.channelPasswordDialog.hidden = true;
  if (resolve) resolve(value);
}

function ensureDefaultChannelSelected(snapshot) {
  if (state.userSelectedChannel || Number(state.selectedChannelId || 0)) return;
  const defaultChannel = findDefaultChannel(snapshot);
  if (!defaultChannel) return;

  state.selectedClientId = 0;
  state.selectedChannelId = defaultChannel.id;
  if (state.chatScope === "channel") applyChatScope();
}

function findDefaultChannel(snapshot) {
  const channels = snapshot?.channels || [];
  return channels.find((channel) => channel.default) ||
    channels.find((channel) => channel.id === Number(state.config.defaultChannelId || 0)) ||
    channels.find((channel) => state.config.defaultChannelName && channel.name === state.config.defaultChannelName) ||
    channels[0] ||
    null;
}

function updateChannelTab(snapshot) {
  if (!els.channelTabName) return;
  const currentChannel = snapshot.channels.find((channel) => channel.id === Number(state.currentChannelId || 0));
  els.channelTabName.textContent = currentChannel?.name || "未进入频道";
}

function setChatScope(scope) {
  state.chatScope = scope === "server" || isPrivateScope(scope) ? scope : "channel";
  applyChatScope();
  renderChatLog();
}

function applyChatScope() {
  if (state.chatScope === "server") {
    els.targetMode.value = "3";
    els.targetId.value = 0;
  } else if (isPrivateScope(state.chatScope)) {
    els.targetMode.value = "1";
    els.targetId.value = privateClientId(state.chatScope);
  } else {
    const channelId = Number(state.currentChannelId || findDefaultChannel(state.snapshot)?.id || 0);
    els.targetMode.value = "2";
    els.targetId.value = channelId;
  }

  els.serverChatTab?.classList.toggle("active", state.chatScope === "server");
  els.channelChatTab?.classList.toggle("active", state.chatScope === "channel");
  for (const tab of els.privateChatTabs?.querySelectorAll(".chat-tab") || []) {
    tab.classList.toggle("active", tab.dataset.scope === state.chatScope);
  }
}

function renderPrivateChatTabs() {
  if (!els.privateChatTabs) return;
  els.privateChatTabs.innerHTML = "";

  for (const [clientId, tab] of state.privateTabs) {
    const client = state.snapshot?.clients?.find((item) => item.id === clientId);
    const nickname = client?.nickname || tab.nickname || clientName(clientId);
    tab.nickname = nickname;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-tab";
    button.dataset.scope = privateScope(clientId);
    button.title = `与 ${nickname} 私聊`;
    button.classList.toggle("active", state.chatScope === button.dataset.scope);

    const badge = document.createElement("span");
    badge.className = "tab-badge";
    badge.textContent = "P";
    const label = document.createElement("span");
    label.textContent = nickname;
    button.append(badge, label);
    button.addEventListener("click", () => setChatScope(privateScope(clientId)));
    els.privateChatTabs.append(button);
  }
}

function renderIdentity(snapshot) {
  if (!els.identityName || !els.serverInfo) {
    updateChannelTab(snapshot);
    return;
  }
  const selectedClient = snapshot.clients.find((client) => client.id === state.selectedClientId);
  const selectedChannel = snapshot.channels.find((channel) => channel.id === state.selectedChannelId);
  const title = selectedClient?.nickname || selectedChannel?.name || snapshot.server.name || "TeamSpeak";

  els.identityName.textContent = title;
  els.channelTabName.textContent = selectedChannel?.name || "默认频道";

  const rows = selectedClient
    ? [
        ["版本:", snapshot.server.version || "-"],
        ["在线时间:", "-"],
        ["徽章柜:", { badge: true }],
        ["服务器组:", groupText(selectedClient.serverGroups)],
        ["频道组:", "Guest"]
      ]
    : [
        ["版本:", snapshot.server.version || "-"],
        ["在线时间:", formatUptime(snapshot.server.uptime)],
        ["徽章柜:", { badge: true }],
        ["服务器组:", snapshot.server.status || "online"],
        ["频道组:", selectedChannel?.name || "Guest"]
      ];

  const existing = els.serverInfo.querySelector(".identity-grid");
  existing.innerHTML = "";
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    if (typeof value === "object" && value.badge) {
      const badge = document.createElement("span");
      badge.className = "badge-shield";
      dd.append(badge);
    } else {
      dd.textContent = value;
    }
    existing.append(dt, dd);
  }
}

function renderEvent(event) {
  const payload = event.payload || {};

  if (event.type === "notifytextmessage") {
    const name = payload.invokername || "Server";
    const text = payload.msg || "";
    const targetMode = Number(payload.targetmode || 0);
    if (targetMode === 2) {
    const channel = Number(payload.target || payload.cid || 0);
      const prefix = channel ? `[${channelName(channel)}] ` : "";
      addChannelLog(`${prefix}${name}: ${text}`);
      return;
    }
    if (targetMode === 3) {
      addServerLog(`${name}: ${text}`);
      return;
    }
    const senderId = Number(payload.invokerid || 0);
    const scope = privateScope(senderId);
    if (senderId && state.privateTabs.has(senderId)) {
      addChat(`${name}: ${text}`, "normal", scope);
    } else {
      addServerLog(`[私聊] ${name}: ${text}`);
    }
    return;
  }

  if (event.type === "notifycliententerview") {
    if (String(payload.client_type || "0") === "1") return;
    const name = payload.client_nickname || clientName(payload.clid);
    const channel = channelName(payload.ctid);
    addServerLog(`${name} 进入服务器，进入频道 ${channel}`, "system");
    return;
  }

  if (event.type === "notifyclientleftview") {
    const name = clientName(payload.clid);
    const reason = payload.reasonmsg ? `（${payload.reasonmsg}）` : "";
    addServerLog(`${name} 离开服务器${reason}`, "system");
    return;
  }

  if (event.type === "notifyclientmoved") {
    const name = clientName(payload.clid);
    const channel = channelName(payload.ctid);
    const invoker = payload.invokername ? `，操作者 ${payload.invokername}` : "";
    addServerLog(`${name} 被移动到频道 ${channel}${invoker}`, "system");
    return;
  }

  if (event.type === "notifychannelcreated") {
    const invoker = payload.invokername || "未知用户";
    const channel = payload.channel_name || channelName(payload.cid);
    addServerLog(`${invoker} 创建频道 ${channel}`, "system");
    return;
  }

  if (event.type === "notifychanneldeleted") {
    const invoker = payload.invokername || "未知用户";
    const channel = channelName(payload.cid);
    addServerLog(`${invoker} 删除频道 ${channel}`, "system");
    return;
  }

  if (event.type === "notifychanneledited") {
    const invoker = payload.invokername || "未知用户";
    const channel = channelName(payload.cid);
    addServerLog(`${invoker} 修改频道 ${channel}`, "system");
    return;
  }

  if (event.type === "notifychannelmoved") {
    const channel = payload.channel_name || channelName(payload.cid);
    const parent = payload.cpid ? channelName(payload.cpid) : "服务器根目录";
    addServerLog(`频道 ${channel} 被移动到 ${parent}`, "system");
    return;
  }

  if (event.type === "notifyclientupdated") {
    const name = payload.client_nickname || clientName(payload.clid);
    addServerLog(`${name} 更新了客户端状态`, "system");
    return;
  }

  if (event.type === "notifyserveredited" || event.type === "notifyserverupdated") {
    const invoker = payload.invokername ? `，操作者 ${payload.invokername}` : "";
    addServerLog(`服务器设置已修改${invoker}`, "system");
  }
}

function addServerLog(text, tone = "normal") {
  addChat(text, tone, "server");
}

function addChannelLog(text, tone = "normal") {
  addChat(text, tone, "channel");
}

function addChat(text, tone = "normal", scope = "server") {
  const log = logForScope(scope);
  if (!log) return;
  log.push({
    text,
    tone,
    time: new Date()
  });
  if (log.length > 500) log.shift();

  if (state.chatScope === scope) renderChatLog();
}

function renderChatLog() {
  if (!els.chatLog) return;
  els.chatLog.innerHTML = "";
  for (const entry of logForScope(state.chatScope) || []) {
    els.chatLog.append(createChatEntry(entry));
  }
  els.chatLog.scrollTop = els.chatLog.scrollHeight;
}

function resetChatLogs() {
  state.logs.server = [];
  state.logs.channel = [];
  state.logs.private = {};
  state.privateTabs.clear();
  state.serverConnectionLogged = false;
  state.lastChannelNoticeId = 0;
  renderPrivateChatTabs();
  renderChatLog();
}

function createChatEntry({ text, tone = "normal", time = new Date() }) {
  const entry = document.createElement("div");
  entry.className = `chat-entry ${tone === "error" ? "chat-error" : ""} ${tone === "system" ? "chat-system" : ""} ${tone === "success" ? "chat-success" : ""}`;

  const timeEl = document.createElement("span");
  timeEl.className = "chat-time";
  timeEl.textContent = `<${time.toLocaleTimeString("zh-CN", { hour12: false })}>`;

  const body = document.createElement("span");
  body.textContent = ` ${text}`;

  entry.append(timeEl, body);
  return entry;
}

function clientName(id) {
  const clientId = Number(id || 0);
  const client = state.snapshot?.clients?.find((item) => item.id === clientId);
  return client?.nickname || `用户 ${clientId || "未知"}`;
}

function channelName(id) {
  const channelId = Number(id || 0);
  const channel = state.snapshot?.channels?.find((item) => item.id === channelId);
  return channel?.name || `频道 ${channelId || "未知"}`;
}

function noticeCurrentChannel(channelId, fallbackName = "") {
  const id = Number(channelId || 0);
  if (!id || state.lastChannelNoticeId === id) return;
  state.lastChannelNoticeId = id;
  addChannelLog(`当前频道: ${fallbackName || channelName(id)}`, "system");
}

function privateScope(clientId) {
  return `private:${Number(clientId || 0)}`;
}

function isPrivateScope(scope) {
  return /^private:\d+$/.test(String(scope || ""));
}

function privateClientId(scope) {
  const match = /^private:(\d+)$/.exec(String(scope || ""));
  return Number(match?.[1] || 0);
}

function privateLog(clientId) {
  const id = Number(clientId || 0);
  if (!id) return [];
  if (!state.logs.private[id]) state.logs.private[id] = [];
  return state.logs.private[id];
}

function logForScope(scope) {
  if (scope === "server" || scope === "channel") return state.logs[scope];
  if (isPrivateScope(scope)) return privateLog(privateClientId(scope));
  return null;
}

function scopeForTarget(targetMode, target) {
  const mode = Number(targetMode || 3);
  if (mode === 2) return "channel";
  if (mode === 1) {
    const scope = privateScope(target);
    return state.privateTabs.has(privateClientId(scope)) ? scope : "server";
  }
  return "server";
}

function formatUptime(seconds) {
  const total = Number(seconds || 0);
  if (!total) return "-";
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function groupText(groups) {
  if (!groups) return "Guest";
  if (String(groups).split(",").includes("6")) return "Server Admin";
  return `Group ${groups}`;
}

function showDialog() {
  els.connectionDialog.hidden = false;
  const focusTarget = els.password || els.nickname || els.host;
  focusTarget?.focus();
  focusTarget?.select?.();
}

function hideDialog() {
  els.connectionDialog.hidden = true;
}

function bindDialogDragging() {
  for (const panel of document.querySelectorAll(".dialog-backdrop > section")) {
    if (panel.dataset.dragBound) continue;
    const handle = panel.querySelector("[data-dialog-drag-handle]");
    if (!handle) continue;
    panel.dataset.dragBound = "true";
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const rect = panel.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      panel.style.position = "fixed";
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      panel.style.margin = "0";
      const move = (moveEvent) => {
        const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
        panel.style.left = `${Math.max(0, Math.min(maxLeft, moveEvent.clientX - offsetX))}px`;
        panel.style.top = `${Math.max(0, Math.min(maxTop, moveEvent.clientY - offsetY))}px`;
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop, { once: true });
      event.preventDefault();
    });
  }
}

function toggleAdvanced() {
  const opening = els.advancedFields.hidden;
  els.advancedFields.hidden = !opening;
  els.moreButton.textContent = opening ? "▲ 更少(M)" : "▼ 更多(M)";
}

bindDialogDragging();

els.connectForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const payload = {
    host: els.host.value.trim(),
    queryPort: Number(els.queryPort.value),
    serverPort: Number(els.serverPort.value),
    nickname: els.nickname.value.trim() || "TeamSpeakUser",
    serverPassword: els.password.value
  };
  state.pageClosing = false;
  state.manualDisconnect = false;
  state.lastConnectionPayload = payload;
  cancelWebSocketReconnect();
  hideDialog();
  state.userSelectedChannel = false;
  state.selectedChannelId = 0;
  state.currentChannelId = 0;
  state.selectedClientId = 0;
  state.voice.autoStartAttempted = false;
  resetChatLogs();
  setChatScope("server");
  addChat(`尝试连接服务器... ${payload.host}`, "system");
  send("connect", payload);
});

els.channelPasswordForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  settleChannelPassword(els.channelPasswordInput.value);
});
els.channelPasswordCancelButton?.addEventListener("click", () => settleChannelPassword(null));
els.startTextChatMenuItem?.addEventListener("click", () => {
  const client = contextClient();
  closeUserContextMenu();
  if (client) openPrivateChat(client);
});
els.adjustVolumeMenuItem?.addEventListener("click", () => {
  const client = contextClient();
  closeUserContextMenu();
  if (client) openVolumeDialog(client);
});
els.voiceDetectionMenuItem?.addEventListener("click", openVoiceDetectionDialog);
els.voiceDetectionTestButton?.addEventListener("click", () => {
  startVoiceDetectionTest();
});
els.voiceDetectionApplyButton?.addEventListener("click", closeVoiceDetectionDialog);
function selectNoiseModel(model, checked) {
  const restartTest = state.voiceDetection.testing;
  if (restartTest) stopVoiceDetectionTest();
  state.voiceSettings.noiseModel = checked ? model : null;
  updateNoiseSuppressionUi();
  applyNoiseSuppressionSettings()
    .then(() => {
      if (restartTest) return startVoiceDetectionTest();
      return null;
    })
    .catch((error) => addChat(error.message || String(error), "error"));
}
els.voiceModelDeepFilter?.addEventListener("change", () => {
  selectNoiseModel("deepfilternet", els.voiceModelDeepFilter.checked);
});
els.voiceModelGtcrn?.addEventListener("change", () => {
  selectNoiseModel("gtcrn", els.voiceModelGtcrn.checked);
});
els.voiceNoiseLevel?.addEventListener("input", () => {
  const model = state.voiceSettings.noiseModel;
  if (!model) return;
  const level = Math.max(0, Math.min(3, Number(els.voiceNoiseLevel.value || 0)));
  state.voiceSettings.noiseLevels[model] = level;
  if (state.voice.enhancerNode?.kind === model) state.voice.enhancerNode.setLevel?.(level);
  if (state.voiceDetection.enhancerNode?.kind === model) state.voiceDetection.enhancerNode.setLevel?.(level);
  updateNoiseSuppressionUi();
});
els.volumeSlider?.addEventListener("input", queueVolumePreview);
els.volumeResetButton?.addEventListener("click", () => {
  els.volumeSlider.value = "0";
  queueVolumePreview();
});
els.volumeForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  saveUserVolume();
});
els.volumeCancelButton?.addEventListener("click", cancelVolumeDialog);
document.addEventListener("pointerdown", (event) => {
  if (!els.userContextMenu?.hidden && !els.userContextMenu.contains(event.target)) closeUserContextMenu();
  if (!els.selfContextMenu?.hidden && !els.selfContextMenu.contains(event.target)) closeSelfContextMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeUserContextMenu();
    closeSelfContextMenu();
    if (!els.volumeDialog?.hidden) cancelVolumeDialog();
    if (!els.voiceDetectionDialog?.hidden) closeVoiceDetectionDialog();
  }
});

els.connectButton?.addEventListener("click", showDialog);
els.dialogCloseButton.addEventListener("click", hideDialog);
els.cancelButton.addEventListener("click", hideDialog);
els.moreButton.addEventListener("click", toggleAdvanced);
els.newTabButton.addEventListener("click", () => {
  addChat("当前网页端已在一个标签中运行", "system");
});
els.disconnectButton?.addEventListener("click", () => {
  state.manualDisconnect = true;
  cancelWebSocketReconnect();
  if (state.voice.sessionId || state.voice.active || state.voice.starting) stopVoiceBridge();
  send("disconnect");
  addChat("断开服务器连接", "system");
});
els.refreshButton?.addEventListener("click", () => send("refresh"));
els.microphoneMuteButton?.addEventListener("click", toggleMicrophoneMute);
els.serverMuteButton?.addEventListener("click", toggleServerMute);
els.serverChatTab?.addEventListener("click", () => setChatScope("server"));
els.channelChatTab?.addEventListener("click", () => setChatScope("channel"));

els.chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const message = els.chatInput.value.trim();
  if (!message) return;
  applyChatScope();
  if (Number(els.targetMode.value) === 2 && !Number(els.targetId.value || 0)) {
    addChat("请先进入或选择一个频道，再发送频道聊天消息。", "error");
    return;
  }
  send("sendText", {
    targetMode: Number(els.targetMode.value),
    target: Number(els.targetId.value),
    message
  });
  els.chatInput.value = "";
});

window.addEventListener("pagehide", () => {
  state.pageClosing = true;
  cancelWebSocketReconnect();
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: "pageClosing", payload: {} }));
  }
  if (state.voice.sessionId || state.voice.active || state.voice.starting || state.voice.stopping) {
    if (state.ws?.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({
        type: "voiceStop",
        payload: state.voice.sessionId ? { sessionId: state.voice.sessionId } : {}
      }));
    }
  }
});

setStatus("idle");
updateVoiceButton();
applyChatScope();
preloadClientStatusAssets();
addChat("欢迎使用 TeamSpeak 3 Web", "system");
loadDefaults().then(showDialog).catch((error) => addChat(error.message, "error"));

function preloadClientStatusAssets() {
  for (const source of [
    "/assets/ts3-client-idle-original.svg",
    "/assets/ts3-client-talking-original.svg",
    "/assets/ts3-client-input-muted-original.svg",
    "/assets/ts3-client-output-muted-original.svg"
  ]) {
    const image = new Image();
    image.src = source;
  }
}

function maybeAutoStartVoice() {
  if (!state.connected || !state.snapshot) return;
  if (state.voice.autoStartAttempted) return;
  if (state.voice.active || state.voice.starting || state.voice.stopping) return;

  const cooldownMs = voiceCooldownRemainingMs();
  if (cooldownMs > 0) {
    beginVoiceCooldown(cooldownMs);
    return;
  }

  state.voice.autoStartAttempted = true;
  startVoiceBridge({ automatic: true });
}

function getVoiceChannelId() {
  if (state.userSelectedChannel && Number(state.selectedChannelId || 0)) {
    return Number(state.selectedChannelId);
  }
  const defaultChannel = findDefaultChannel(state.snapshot);
  return Number(defaultChannel?.id || 0) || Number(state.config.defaultChannelId || 0) || Number(state.selectedChannelId || 0) || 0;
}

function startVoiceBridge(_options = {}) {
  if (state.voice.active || state.voice.starting || state.voice.stopping) {
    return;
  }
  const cooldownMs = voiceCooldownRemainingMs();
  if (cooldownMs > 0) {
    setVoiceUi("starting", `冷却 ${Math.ceil(cooldownMs / 1000)}s`);
    addChat(`语音桥接正在冷却，请 ${Math.ceil(cooldownMs / 1000)} 秒后再试。`, "system");
    updateVoiceButton();
    return;
  }
  if (!state.connected) {
    setVoiceUi("error", "请先连接服务器");
    addChat("请先连接 TS3 服务器，再启动语音桥接", "error");
    return;
  }
  if (!window.isSecureContext) {
    setVoiceUi("error", "需要 HTTPS");
    addChat("公网麦克风访问需要 HTTPS；请用 https 域名，或在服务器本机用 http://127.0.0.1 测试", "error");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    setVoiceUi("error", "无麦克风 API");
    addChat("当前浏览器不支持麦克风访问", "error");
    return;
  }

  state.voice.starting = true;
  setVoiceUi("starting", "正在启动");
  updateVoiceButton();
  addChat("正在启动每用户 TS3 桥接客户端...", "system");
  send("voiceStart", {
    nickname: els.nickname.value.trim() || "TeamSpeakUser",
    channelId: getVoiceChannelId()
  });
}

async function handleVoiceStarted(payload) {
  if (state.voice.stopRequested || state.voice.stopping) {
    send("voiceStop", { sessionId: payload.sessionId });
    return;
  }
  state.voice.sessionId = payload.sessionId;
  setVoiceUi("starting", "等待麦克风授权");
  state.voice.stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true
    },
    video: false
  });

  const audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  const microphoneSource = audioContext.createMediaStreamSource(state.voice.stream);
  const microphoneMuteGain = audioContext.createGain();
  const speakingAnalyser = audioContext.createAnalyser();
  const rawSpeakingAnalyser = audioContext.createAnalyser();
  const rawAnalyserSink = audioContext.createGain();
  const outboundDestination = audioContext.createMediaStreamDestination();
  const keepaliveOscillator = audioContext.createOscillator();
  const keepaliveGain = audioContext.createGain();
  microphoneMuteGain.gain.value = 0;
  rawAnalyserSink.gain.value = 0;
  keepaliveGain.gain.value = 0;
  microphoneMuteGain.connect(outboundDestination);
  speakingAnalyser.fftSize = 512;
  speakingAnalyser.smoothingTimeConstant = 0;
  rawSpeakingAnalyser.fftSize = 512;
  rawSpeakingAnalyser.smoothingTimeConstant = 0;
  microphoneSource.connect(rawSpeakingAnalyser);
  rawSpeakingAnalyser.connect(rawAnalyserSink).connect(audioContext.destination);
  keepaliveOscillator.connect(keepaliveGain).connect(outboundDestination);
  keepaliveOscillator.start();
  await audioContext.resume().catch(() => null);
  state.voice.audioContext = audioContext;
  state.voice.microphoneSource = microphoneSource;
  state.voice.microphoneMuteGain = microphoneMuteGain;
  state.voice.speakingAnalyser = speakingAnalyser;
  state.voice.rawSpeakingAnalyser = rawSpeakingAnalyser;
  state.voice.rawAnalyserSink = rawAnalyserSink;
  state.voice.gateNoiseFloorDb = null;
  state.voice.gateCalibratingUntil = Date.now() + 700;
  state.voice.gateOpen = false;
  state.voice.gateHoldUntil = 0;
  state.voice.outboundStream = outboundDestination.stream;
  state.voice.keepaliveOscillator = keepaliveOscillator;
  await configureMicrophoneAudioChain();
  startLocalSpeakingMonitor();

  const pc = new RTCPeerConnection({
    iceServers: state.config.iceServers,
    iceCandidatePoolSize: 1
  });
  state.voice.pc = pc;
  state.voice.pendingCandidates = [];
  state.voice.localIceCandidates = {};
  state.voice.remoteIceCandidates = {};
  state.voice.iceCandidateErrors = [];

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      incrementBrowserCandidateType(state.voice.localIceCandidates, event.candidate);
    }
    send("voiceSignal", {
      sessionId: state.voice.sessionId,
      candidate: event.candidate
    });
  };

  pc.onicecandidateerror = (event) => {
    state.voice.iceCandidateErrors.push({
      url: event.url || "",
      errorCode: Number(event.errorCode || 0),
      errorText: event.errorText || ""
    });
    state.voice.iceCandidateErrors = state.voice.iceCandidateErrors.slice(-10);
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "failed") reportWebRtcFailure(pc);
  };

  pc.onicegatheringstatechange = () => {
    if (pc.iceGatheringState === "complete") sendVoiceDiagnostics(pc);
  };

  pc.onconnectionstatechange = () => {
    setVoiceUi(pc.connectionState === "connected" ? "on" : "starting", `WebRTC ${pc.connectionState}`);
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
      setVoiceUi("error", `WebRTC ${pc.connectionState}`);
      reportWebRtcFailure(pc);
    }
  };

  pc.ontrack = (event) => {
    const [stream] = event.streams;
    const audio = state.voice.remoteAudio || new Audio();
    audio.autoplay = true;
    audio.playsInline = true;
    audio.srcObject = stream || new MediaStream([event.track]);
    audio.muted = state.voice.outputMuted;
    state.voice.remoteAudio = audio;
    audio.play().catch((error) => addChat(`浏览器播放桥接音频失败: ${error.message}`, "error"));
  };

  for (const track of state.voice.outboundStream.getAudioTracks()) {
    pc.addTrack(track, state.voice.outboundStream);
  }

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send("voiceSignal", {
    sessionId: state.voice.sessionId,
    description: pc.localDescription
  });

  state.voice.active = true;
  state.voice.starting = false;
  syncNativeMuteState();
  updateVoiceButton();
  setVoiceUi("starting", "正在协商");
  addChat(`已为 ${payload.nickname} 创建独立桥接会话`, "success");
}

async function handleVoiceSignal(payload) {
  if (!state.voice.pc || payload.sessionId !== state.voice.sessionId) return;

  if (payload.description) {
    await state.voice.pc.setRemoteDescription(payload.description);
    await flushPendingCandidates();
    return;
  }

  if (payload.candidate) {
    incrementBrowserCandidateType(state.voice.remoteIceCandidates, payload.candidate);
    if (!state.voice.pc.remoteDescription) {
      state.voice.pendingCandidates.push(payload.candidate);
      return;
    }
    await state.voice.pc.addIceCandidate(payload.candidate);
  }
}

function incrementBrowserCandidateType(counts, candidate) {
  const text = String(candidate?.candidate || candidate || "");
  const type = text.match(/\btyp\s+(host|srflx|prflx|relay)\b/i)?.[1]?.toLowerCase() || "unknown";
  counts[type] = Number(counts[type] || 0) + 1;
}

function sendVoiceDiagnostics(pc) {
  if (!state.voice.sessionId) return;
  send("voiceDiagnostic", {
    sessionId: state.voice.sessionId,
    connectionState: pc?.connectionState || "",
    iceConnectionState: pc?.iceConnectionState || "",
    iceGatheringState: pc?.iceGatheringState || "",
    localCandidates: state.voice.localIceCandidates,
    remoteCandidates: state.voice.remoteIceCandidates,
    candidateErrors: state.voice.iceCandidateErrors
  });
}

function reportWebRtcFailure(pc) {
  const now = Date.now();
  if (now - Number(state.voice.lastIceFailureReportAt || 0) < 1500) return;
  state.voice.lastIceFailureReportAt = now;
  sendVoiceDiagnostics(pc);
  const local = JSON.stringify(state.voice.localIceCandidates || {});
  const remote = JSON.stringify(state.voice.remoteIceCandidates || {});
  const [minimum, maximum] = state.config.icePortRange || [40000, 40100];
  addChat(
    `WebRTC 连接失败。ICE local=${local}, remote=${remote}。请检查服务器 UDP ${minimum}-${maximum} 安全组/防火墙；若仍失败，请配置 TURN。`,
    "error"
  );
}

async function flushPendingCandidates() {
  if (!state.voice.pc?.remoteDescription) return;
  const candidates = state.voice.pendingCandidates.splice(0);
  for (const candidate of candidates) {
    await state.voice.pc.addIceCandidate(candidate);
  }
}

function handleVoiceStatus(payload) {
  const text = payload.message || payload.state || "voice status";
  const stateText = payload.state || "active";
  if (Number(payload.retryAfterMs || 0) > 0) {
    beginVoiceCooldown(Number(payload.retryAfterMs));
  }
  const tone = stateText.includes("error") ||
    stateText.includes("stderr") ||
    stateText.includes("exit") ||
    stateText.includes("not-found") ||
    stateText.includes("failed") ||
    stateText.includes("banned")
    ? "error"
    : stateText.includes("receiving") ||
      stateText.includes("rtp") ||
      stateText.includes("joined") ||
      stateText === "connected"
      ? "on"
      : "starting";
  setVoiceUi(tone, stateText);
  addChat(text, payload.state === "adapter-mock" ? "system" : "success");
}

function updateVoiceStats(payload) {
  const packets = payload.adapter?.rtpPackets || 0;
  const playbackPackets = payload.browserPlayback?.rtpPackets || 0;
  if (!state.voice.active) return;
  els.latencyText.textContent = playbackPackets > 0
    ? `RTP in ${packets} / out ${playbackPackets} packets`
    : `RTP ${packets} packets`;
  if (playbackPackets > 0) {
    setVoiceUi("on", `RTP ${packets}/${playbackPackets}`);
    return;
  }
  if (packets > 0) {
    setVoiceUi("on", `RTP ${packets}`);
  }
}

function stopVoiceBridge(options = {}) {
  const sessionId = state.voice.sessionId;
  cleanupLocalVoice(true, {
    stopping: true,
    stopRequested: true,
    restartAfterStop: Boolean(options.restartAfterStop)
  });
  setVoiceUi("starting", "正在停止");
  updateVoiceButton();
  send("voiceStop", sessionId ? { sessionId } : {});
}

function cleanupLocalVoice(announce, options = {}) {
  const cooldownUntil = state.voice.cooldownUntil || 0;
  const cooldownTimer = state.voice.cooldownTimer || null;
  const autoStartAttempted = state.voice.autoStartAttempted;
  const restartAfterStop = Boolean(options.restartAfterStop || state.voice.restartAfterStop);
  const inputMuted = state.voice.inputMuted;
  const outputMuted = state.voice.outputMuted;
  if (state.voiceDetection.usesVoiceStream) stopVoiceDetectionTest();
  stopLocalSpeakingMonitor();
  if (state.voice.keepaliveOscillator) {
    state.voice.keepaliveOscillator.stop();
  }
  disposeEnhancerProcessor(state.voice.enhancerNode);
  if (state.voice.audioContext) {
    state.voice.audioContext.close().catch(() => null);
  }
  if (state.voice.pc) {
    state.voice.pc.onicecandidate = null;
    state.voice.pc.onicecandidateerror = null;
    state.voice.pc.oniceconnectionstatechange = null;
    state.voice.pc.onicegatheringstatechange = null;
    state.voice.pc.onconnectionstatechange = null;
    state.voice.pc.ontrack = null;
    state.voice.pc.close();
  }
  if (state.voice.stream) {
    for (const track of state.voice.stream.getTracks()) track.stop();
  }
  if (state.voice.remoteAudio) {
    state.voice.remoteAudio.pause();
    state.voice.remoteAudio.srcObject = null;
  }

  state.voice = {
    active: false,
    starting: false,
    stopping: Boolean(options.stopping),
    stopRequested: Boolean(options.stopRequested),
    restartAfterStop,
    autoStartAttempted,
    inputMuted,
    outputMuted,
    sessionId: null,
    pc: null,
    stream: null,
    outboundStream: null,
    audioContext: null,
    microphoneSource: null,
    microphoneMuteGain: null,
    enhancerNode: null,
    enhancerState: null,
    keepaliveOscillator: null,
    remoteAudio: null,
    speakingAnalyser: null,
    rawSpeakingAnalyser: null,
    rawAnalyserSink: null,
    speakingMonitorTimer: null,
    localTalking: false,
    gateNoiseFloorDb: null,
    gateCalibratingUntil: 0,
    gateOpen: false,
    gateHoldUntil: 0,
    enhancerGeneration: 0,
    voiceGateTesting: false,
    pendingCandidates: [],
    localIceCandidates: {},
    remoteIceCandidates: {},
    iceCandidateErrors: [],
    lastIceFailureReportAt: 0,
    cooldownUntil,
    cooldownTimer
  };
  setVoiceUi("off", "语音未启用");
  updateVoiceButton();
  if (announce) addChat("正在停止语音桥接", "system");
}

function beginVoiceCooldown(ms) {
  const durationMs = Math.max(0, Number(ms || 0));
  if (!durationMs) return;
  state.voice.cooldownUntil = Math.max(state.voice.cooldownUntil || 0, Date.now() + durationMs);
  if (state.voice.cooldownTimer) {
    clearTimeout(state.voice.cooldownTimer);
    state.voice.cooldownTimer = null;
  }
  tickVoiceCooldown();
}

function tickVoiceCooldown() {
  const remainingMs = voiceCooldownRemainingMs();
  if (remainingMs <= 0) {
    if (state.voice.cooldownTimer) {
      clearTimeout(state.voice.cooldownTimer);
      state.voice.cooldownTimer = null;
    }
    state.voice.cooldownUntil = 0;
    if (!state.voice.active && !state.voice.starting && !state.voice.stopping) {
      setVoiceUi("off", "语音未启用");
    }
    updateVoiceButton();
    maybeAutoStartVoice();
    return;
  }

  if (!state.voice.active && !state.voice.starting && !state.voice.stopping) {
    setVoiceUi("starting", `冷却 ${Math.ceil(remainingMs / 1000)}s`);
  }
  updateVoiceButton();
  state.voice.cooldownTimer = setTimeout(tickVoiceCooldown, Math.min(1000, remainingMs));
}

function voiceCooldownRemainingMs() {
  return Math.max(0, (state.voice.cooldownUntil || 0) - Date.now());
}

function toggleMicrophoneMute() {
  state.voice.inputMuted = !state.voice.inputMuted;
  applyMicrophoneMute();
  syncNativeMuteState();
  updateVoiceButton();
  addChat(state.voice.inputMuted ? "麦克风已静音" : "麦克风静音已取消", "system");
}

function toggleServerMute() {
  state.voice.outputMuted = !state.voice.outputMuted;
  applyServerMute();
  syncNativeMuteState();
  updateVoiceButton();
  addChat(state.voice.outputMuted ? "服务器声音已静音" : "服务器声音静音已取消", "system");
}

function applyMicrophoneMute() {
  if (state.voice.speakingAnalyser) {
    updateLocalSpeakingIndicator();
    return;
  }
  if (state.voice.microphoneMuteGain) {
    state.voice.microphoneMuteGain.gain.value = state.voice.inputMuted ? 0 : 1;
    return;
  }
  if (!state.voice.stream) return;
  for (const track of state.voice.stream.getAudioTracks()) {
    track.enabled = !state.voice.inputMuted;
  }
}

function applyServerMute() {
  if (state.voice.remoteAudio) {
    state.voice.remoteAudio.muted = state.voice.outputMuted;
  }
}

function syncNativeMuteState() {
  applyLiveClientStates(state.snapshot?.clients || []);
  if (!state.voice.sessionId) return;
  send("voiceMute", {
    sessionId: state.voice.sessionId,
    inputMuted: state.voice.inputMuted,
    outputMuted: state.voice.outputMuted
  });
}

function startLocalSpeakingMonitor() {
  stopLocalSpeakingMonitor();
  state.voice.gateNoiseFloorDb = null;
  state.voice.gateCalibratingUntil = Date.now() + 700;
  state.voice.gateOpen = false;
  state.voice.gateHoldUntil = 0;
  state.voice.speakingMonitorTimer = window.setInterval(updateLocalSpeakingIndicator, 30);
  updateLocalSpeakingIndicator();
}

function stopLocalSpeakingMonitor() {
  if (state.voice.speakingMonitorTimer) {
    clearInterval(state.voice.speakingMonitorTimer);
    state.voice.speakingMonitorTimer = null;
  }
  if (state.voice.localTalking) {
    state.voice.localTalking = false;
    applyLiveClientStates(state.snapshot?.clients || []);
  }
}

function updateLocalSpeakingIndicator() {
  const analyser = state.voice.speakingAnalyser;
  if (!analyser) return;
  const levelDb = readMicrophoneLevelDb(analyser);
  const nowMs = Date.now();
  const calibrating = nowMs < state.voice.gateCalibratingUntil;
  if (state.voice.gateNoiseFloorDb === null || calibrating) {
    state.voice.gateNoiseFloorDb = state.voice.gateNoiseFloorDb === null
      ? levelDb
      : state.voice.gateNoiseFloorDb * 0.82 + levelDb * 0.18;
  } else if (!state.voice.gateOpen && levelDb < state.voice.gateNoiseFloorDb + 2) {
    state.voice.gateNoiseFloorDb = state.voice.gateNoiseFloorDb * 0.985 + levelDb * 0.015;
  }

  const configuredThreshold = Number(state.voiceDetection.threshold ?? -30);
  const adaptiveThreshold = Math.max(
    configuredThreshold,
    Number(state.voice.gateNoiseFloorDb ?? VOICE_GATE_MIN_DB) + 6
  );
  const canTransmit = !calibrating && !state.voice.inputMuted && !state.voice.voiceGateTesting;
  if (!canTransmit) {
    state.voice.gateOpen = false;
    state.voice.gateHoldUntil = 0;
  } else if (levelDb >= adaptiveThreshold) {
    state.voice.gateOpen = true;
    state.voice.gateHoldUntil = nowMs + 220;
  } else if (state.voice.gateOpen && nowMs >= state.voice.gateHoldUntil) {
    state.voice.gateOpen = false;
  }
  const talking = canTransmit && state.voice.gateOpen;
  if (state.voice.microphoneMuteGain) {
    const audioContext = state.voice.audioContext;
    if (audioContext) {
      const now = audioContext.currentTime;
      state.voice.microphoneMuteGain.gain.cancelScheduledValues(now);
      state.voice.microphoneMuteGain.gain.setTargetAtTime(talking ? 1 : 0, now, talking ? 0.006 : 0.025);
    } else {
      state.voice.microphoneMuteGain.gain.value = talking ? 1 : 0;
    }
  }
  if (talking === state.voice.localTalking) return;
  state.voice.localTalking = talking;
  applyLiveClientStates(state.snapshot?.clients || []);
}

function updateVoiceButton() {
  if (els.microphoneMuteButton) {
    setMuteButtonState(els.microphoneMuteButton, state.voice.inputMuted, "麦克风已静音", "麦克风未静音");
  }
  if (els.serverMuteButton) {
    setMuteButtonState(els.serverMuteButton, state.voice.outputMuted, "服务器声音已静音", "服务器声音未静音");
  }
}

function setMuteButtonState(button, active, activeText, inactiveText) {
  const text = active ? activeText : inactiveText;
  button.classList.toggle("active", active);
  button.title = text;
  button.setAttribute("aria-label", text);
  button.setAttribute("aria-pressed", active ? "true" : "false");
}

function setVoiceUi(tone, text) {
  const normalized = ["starting", "on", "error", "off"].includes(tone) ? tone : "off";
  const label = text || "语音未启用";

  els.bridgeText.textContent = `语音桥接: ${label}`;
  els.bridgeText.classList.remove("voice-starting", "voice-on", "voice-error");
  if (normalized !== "off") els.bridgeText.classList.add(`voice-${normalized}`);

  updateVoiceButton();
}
