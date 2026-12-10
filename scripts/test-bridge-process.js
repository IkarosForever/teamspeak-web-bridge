const { spawn } = require("node:child_process");
const path = require("node:path");

const child = spawn(process.execPath, [
  path.join(__dirname, "bridge-process.js"),
  "--session",
  "test-session",
  "--host",
  "127.0.0.1",
  "--port",
  "9987",
  "--nickname",
  "BridgeTest",
  "--channel",
  "1"
], {
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"]
});

const seen = {
  started: false,
  receivedRtp: false,
  stopped: false
};

let stdoutBuffer = "";
let stderr = "";

child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk.toString("utf8");
  const lines = stdoutBuffer.split(/\r?\n/);
  stdoutBuffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.state === "diagnostic-started") seen.started = true;
    if (message.state === "diagnostic-receiving-rtp") seen.receivedRtp = true;
    if (message.state === "diagnostic-stopped") seen.stopped = true;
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

  const missing = Object.entries(seen)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length) {
    console.error(`Bridge process test missing events: ${missing.join(", ")}`);
    process.exit(1);
  }

  console.log("Bridge process test passed.");
});

setTimeout(() => {
  for (let i = 0; i < 3; i += 1) {
    child.stdin.write(`${JSON.stringify({
      type: "browserRtp",
      sequenceNumber: i + 1,
      timestamp: 960 * i,
      marker: i === 0,
      payloadType: 111,
      payload: Buffer.from(`packet-${i}`).toString("base64")
    })}\n`);
  }
  child.stdin.write(`${JSON.stringify({ type: "stop" })}\n`);
}, 300);

setTimeout(() => {
  child.kill();
  console.error("Bridge process test timed out.");
  process.exit(1);
}, 5000).unref();
