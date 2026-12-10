require("dotenv").config();

const { waitForBridgeClientJoin } = require("../src/voice/bridgeJoinWatcher");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const nickname = args.nickname || process.env.TS3_QUERY_NICKNAME || "WebBridge";
  const channelId = Number(args.channel || args.channelId || 0);
  const timeoutMs = Number(args.timeoutMs || process.env.TS3_BRIDGE_JOIN_TIMEOUT_MS || 15000);
  const pollMs = Number(args.pollMs || process.env.TS3_BRIDGE_JOIN_POLL_MS || 1000);

  const result = await waitForBridgeClientJoin({
    ts3: {
      host: args.host || process.env.TS3_HOST || "127.0.0.1",
      queryPort: Number(args.queryPort || process.env.TS3_QUERY_PORT || 10011),
      serverPort: Number(args.serverPort || process.env.TS3_SERVER_PORT || 9987),
      username: process.env.TS3_QUERY_USERNAME || "",
      password: process.env.TS3_QUERY_PASSWORD || ""
    },
    nickname,
    channelId,
    timeoutMs,
    pollMs,
    onPoll: ({ attempts, remainingMs }) => {
      process.stdout.write(`Waiting for ${nickname} in TS3 client list... attempt=${attempts} remaining=${remainingMs}ms\n`);
    }
  });

  if (!result.found) {
    console.error(`Bridge client not found: nickname=${nickname} channel=${channelId || "any"}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Bridge client joined: nickname=${result.client.nickname} clid=${result.client.id} cid=${result.client.channelId}`);
}

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = args[index + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = "1";
      continue;
    }
    parsed[key] = next;
    index += 1;
  }
  return parsed;
}

main().catch((error) => {
  console.error(error.message || String(error));
  process.exitCode = 1;
});
