const { spawn } = require("node:child_process");
const path = require("node:path");

const child = spawn(process.execPath, [
  path.join(__dirname, "bridge-process.js"),
  "--session",
  "loopback-session",
  "--host",
  "127.0.0.1",
  "--port",
  "9987",
  "--nickname",
  "LoopbackTest",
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
    console.error(stderr || `Bridge process exited with code ${code}.`);
    process.exit(1);
  }

  if (!sawLoopback) {
    console.error("Bridge loopback test did not receive ts3Opus output.");
    process.exit(1);
  }

  console.log("Bridge loopback test passed.");
});

setTimeout(() => {
  child.stdin.write(`${JSON.stringify({
    type: "browserRtp",
    sequenceNumber: 1,
    timestamp: 960,
    marker: true,
    payloadType: 111,
    payload: Buffer.from("loopback-packet").toString("base64")
  })}\n`);
}, 300);

setTimeout(() => {
  child.kill();
  console.error("Bridge loopback test timed out.");
  process.exit(1);
}, 5000).unref();
