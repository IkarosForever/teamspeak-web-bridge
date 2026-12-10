const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const bridgeDir = path.join(root, "native-bridge");
const cargoToml = path.join(bridgeDir, "Cargo.toml");

const errors = [];
const warnings = [];

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true
  });

  return {
    ok: result.status === 0,
    stdout: (result.stdout || "").trim(),
    stderr: (result.stderr || "").trim(),
    error: result.error
  };
}

function commandVersion(command, args) {
  const result = run(command, args);
  if (!result.ok) {
    const reason = result.error?.message || result.stderr || "not found";
    errors.push(`${command} is not available (${reason}).`);
    return null;
  }
  return result.stdout || result.stderr;
}

if (!fs.existsSync(cargoToml)) {
  errors.push(`Missing native bridge project: ${cargoToml}`);
}

const rustcVersion = commandVersion("rustc", ["--version"]);
const cargoVersion = commandVersion("cargo", ["--version"]);

if (process.platform !== "win32") {
  warnings.push(`Current platform is ${process.platform}. Build the final bridge as a Windows x64 executable for Windows Server 2012 R2.`);
}

if (process.arch !== "x64") {
  warnings.push(`Current architecture is ${process.arch}. The TS3 server target should use a Windows x64 bridge build.`);
}

console.log("Native bridge project:", bridgeDir);
console.log("Node.js:", process.versions.node);
if (rustcVersion) console.log("rustc:", rustcVersion);
if (cargoVersion) console.log("cargo:", cargoVersion);

for (const warning of warnings) {
  console.warn(`Warning: ${warning}`);
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`Error: ${error}`);
  }
  console.error("");
  console.error("Install Rust stable on a build machine, then run:");
  console.error("  cd native-bridge");
  console.error("  cargo build --release");
  console.error("");
  console.error("Rust installer: https://www.rust-lang.org/tools/install");
  process.exit(1);
}

const metadata = run("cargo", ["metadata", "--no-deps", "--format-version", "1"], bridgeDir);
if (!metadata.ok) {
  console.error(metadata.stderr || "cargo metadata failed.");
  process.exit(1);
}

console.log("Native bridge toolchain check passed.");
console.log("Next build command:");
console.log("  cd native-bridge");
console.log("  cargo build --release");
