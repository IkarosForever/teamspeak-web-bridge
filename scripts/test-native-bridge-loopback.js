const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const exe = path.join(
  __dirname,
  "..",
  "native-bridge",
  "target",
  "release",
  process.platform === "win32" ? "teamspeak-web-native-bridge.exe" : "teamspeak-web-native-bridge"
);

if (!fs.existsSync(exe)) {
  console.error(`Native bridge executable not found: ${exe}`);
  console.error("Run npm run build:native-bridge first.");
  process.exit(1);
}

const child = spawn(exe, [
  "--host",
  "127.0.0.1",
  "--port",
  "9987",
  "--nickname",
  "NativeLoopback",
  "--channel",
  "1"
], {
  env: {
    ...process.env,
    BRIDGE_DIAGNOSTIC_LOOPBACK: "1"
  },
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"]
});

let stdoutBuffer = "";
let stderr = "";
let sawLoopback = false;

child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk.toString("utf8");
  const lines = stdoutBuffer.split(/\r?\n/);
  stdoutBuffer = lines.pop() || "";

  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.type === "ts3Opus" && message.payload) {
      sawLoopback = true;
      child.stdin.write(`${JSON.stringify({ type: "stop" })}\n`);
    }
  }
});

child.stderr.on("data", (chunk) => {
  stderr += chunk.toString("utf8");
});

child.on("exit", (code) => {
  if (code !== 0) {
    console.error(stderr || `Native bridge exited with code ${code}.`);
    process.exit(1);
  }

  if (!sawLoopback) {
    console.error("Native bridge loopback test did not receive ts3Opus output.");
    process.exit(1);
  }

  console.log("Native bridge loopback test passed.");
});

setTimeout(() => {
  child.stdin.write(`${JSON.stringify({
    type: "browserRtp",
    sequenceNumber: 1,
    timestamp: 960,
    marker: true,
    payloadType: 111,
    payload: Buffer.from("native-loopback-packet").toString("base64")
  })}\n`);
}, 300);

setTimeout(() => {
  child.kill();
  console.error("Native bridge loopback test timed out.");
  process.exit(1);
}, 5000).unref();
