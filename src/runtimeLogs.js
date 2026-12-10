const fs = require("node:fs");
const path = require("node:path");

function initializeRuntimeLogs(rootDirectory) {
  const root = path.resolve(rootDirectory);
  const crashDirectory = path.join(root, "crashes");
  const unexpectedLeaveDirectory = path.join(root, "unexpected-leaves");

  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(crashDirectory, { recursive: true });
  fs.mkdirSync(unexpectedLeaveDirectory, { recursive: true });

  return {
    root,
    crashDirectory,
    unexpectedLeaveDirectory,
    writeCrash(error, context = {}) {
      return writeJson(crashDirectory, "crash", {
        kind: "service-crash",
        error: serializeError(error),
        context
      });
    },
    writeUnexpectedLeave(context = {}) {
      return writeJson(unexpectedLeaveDirectory, "unexpected-leave", {
        kind: "unexpected-web-user-leave",
        context
      });
    }
  };
}

function installFatalRuntimeLogging(runtimeLogs) {
  let exiting = false;
  const fatal = (kind, error) => {
    if (exiting) return;
    exiting = true;
    runtimeLogs.writeCrash(error, { kind, pid: process.pid });
    process.exitCode = 1;
    setImmediate(() => process.exit(1));
  };

  process.on("uncaughtException", (error) => fatal("uncaughtException", error));
  process.on("unhandledRejection", (reason) => fatal("unhandledRejection", reason));
}

function writeJson(directory, prefix, data) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `${prefix}-${timestamp}-${process.pid}.json`;
  const target = path.join(directory, filename);
  try {
    fs.writeFileSync(target, JSON.stringify({ timestamp: new Date().toISOString(), ...data }, null, 2), "utf8");
    return target;
  } catch (error) {
    console.error("Failed to write runtime log:", error);
    return "";
  }
}

function serializeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      code: error.code || null
    };
  }
  return { name: "UnknownError", message: String(error), stack: null, code: null };
}

module.exports = {
  initializeRuntimeLogs,
  installFatalRuntimeLogging
};
