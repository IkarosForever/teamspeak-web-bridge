const os = require("node:os");

const nodeVersion = process.versions.node;
const [major, minor] = nodeVersion.split(".").map((part) => Number(part));
const isWindows = process.platform === "win32";
const windowsRelease = isWindows ? os.release() : "";
const isWindowsServer2012R2Family = isWindows && windowsRelease.startsWith("6.3");

const errors = [];
const warnings = [];

if (major !== 18) {
  errors.push(`Node.js ${nodeVersion} detected. This project targets Node.js 18.x for Windows Server 2012 R2.`);
}

if (major === 18 && minor < 18) {
  errors.push(`Node.js ${nodeVersion} detected. Use Node.js 18.18.0 or newer in the 18.x line.`);
}

if (isWindowsServer2012R2Family) {
  warnings.push("Windows NT 6.3 detected. Treating this host as the Windows Server 2012 R2 compatibility target.");
}

if (process.platform !== "win32") {
  warnings.push(`Non-Windows host detected (${process.platform}). Runtime check is still valid for Node.js compatibility.`);
}

console.log(`Node.js: ${nodeVersion}`);
console.log(`Platform: ${process.platform} ${windowsRelease || os.release()}`);

for (const warning of warnings) {
  console.warn(`Warning: ${warning}`);
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`Error: ${error}`);
  }
  process.exit(1);
}

console.log("Runtime check passed.");
