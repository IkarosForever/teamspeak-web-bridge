const { Ts3QueryClient } = require("../ts3QueryClient");

const DEFAULT_JOIN_TIMEOUT_MS = 15000;
const DEFAULT_JOIN_POLL_MS = 1000;

async function waitForBridgeClientJoin({
  ts3,
  nickname,
  channelId = 0,
  timeoutMs = DEFAULT_JOIN_TIMEOUT_MS,
  pollMs = DEFAULT_JOIN_POLL_MS,
  signal,
  onPoll
}) {
  const startedAt = Date.now();
  const deadline = startedAt + positiveNumber(timeoutMs, DEFAULT_JOIN_TIMEOUT_MS);
  const intervalMs = positiveNumber(pollMs, DEFAULT_JOIN_POLL_MS);
  const expectedNickname = String(nickname || "").trim();
  if (!expectedNickname) {
    throw new Error("Bridge nickname is empty.");
  }

  throwIfAborted(signal);
  const query = new Ts3QueryClient({
    host: ts3.host,
    queryPort: ts3.queryPort,
    serverPort: ts3.serverPort,
    username: ts3.username || "",
    password: ts3.password || "",
    nickname: `WebBridgeJoinCheck-${process.pid}`,
    timeoutMs: Math.max(5000, Math.min(10000, intervalMs * 4))
  });

  let attempts = 0;
  try {
    await query.connect();

    while (Date.now() <= deadline) {
      throwIfAborted(signal);
      attempts += 1;

      const response = await query.command("clientlist -uid -away -voice -groups");
      const match = findBridgeClient(response.records, {
        nickname: expectedNickname,
        channelId
      });

      if (match) {
        return {
          found: true,
          attempts,
          elapsedMs: Date.now() - startedAt,
          client: match
        };
      }

      if (typeof onPoll === "function") {
        onPoll({
          attempts,
          remainingMs: Math.max(0, deadline - Date.now())
        });
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await sleep(Math.min(intervalMs, remainingMs), signal);
    }

    return {
      found: false,
      attempts,
      elapsedMs: Date.now() - startedAt
    };
  } finally {
    query.disconnect();
  }
}

function findBridgeClient(records, { nickname, channelId = 0 }) {
  const expectedNickname = String(nickname || "").trim();
  const expectedChannelId = Number(channelId || 0);
  const candidates = [];

  for (const record of records || []) {
    const client = normalizeClientRecord(record);
    if (client.type !== "user") continue;
    if (expectedChannelId > 0 && client.channelId !== expectedChannelId) continue;
    candidates.push(client);
  }

  return (
    candidates.find((client) => client.nickname === expectedNickname) ||
    candidates.find((client) => isTs3AutoRenamedNickname(client.nickname, expectedNickname)) ||
    null
  );
}

function isTs3AutoRenamedNickname(actual, expected) {
  if (!actual || !expected || !actual.startsWith(expected)) return false;
  const suffix = actual.slice(expected.length);
  return /^[1-9]\d*$/.test(suffix);
}

function normalizeClientRecord(record) {
  return {
    id: Number(record.clid || 0),
    channelId: Number(record.cid || 0),
    databaseId: Number(record.client_database_id || 0),
    uniqueId: record.client_unique_identifier || "",
    nickname: record.client_nickname || "",
    type: String(record.client_type || "0") === "1" ? "query" : "user"
  };
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const abort = () => {
      cleanup();
      reject(abortError());
    };

    timer = setTimeout(finish, ms);
    if (!signal) return;

    if (signal.aborted) {
      abort();
      return;
    }

    signal.addEventListener("abort", abort, { once: true });
  });
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function abortError() {
  const error = new Error("Operation aborted.");
  error.name = "AbortError";
  return error;
}

module.exports = {
  DEFAULT_JOIN_POLL_MS,
  DEFAULT_JOIN_TIMEOUT_MS,
  findBridgeClient,
  waitForBridgeClientJoin
};
