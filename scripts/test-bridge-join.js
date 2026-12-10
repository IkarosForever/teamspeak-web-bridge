const assert = require("node:assert/strict");
const { findBridgeClient } = require("../src/voice/bridgeJoinWatcher");
const { buildBridgeLaunch, splitCommandLine } = require("../src/voice/ts3BridgeAdapters");

const records = [
  {
    clid: "1",
    cid: "1",
    client_nickname: "serveradmin",
    client_type: "1"
  },
  {
    clid: "11",
    cid: "2",
    client_nickname: "WebBridge",
    client_type: "0",
    client_unique_identifier: "abc"
  },
  {
    clid: "12",
    cid: "3",
    client_nickname: "WebBridge",
    client_type: "0",
    client_unique_identifier: "def"
  },
  {
    clid: "13",
    cid: "4",
    client_nickname: "WebBridge1",
    client_type: "0",
    client_unique_identifier: "ghi"
  }
];

assert.equal(findBridgeClient(records, { nickname: "serveradmin", channelId: 1 }), null);
assert.equal(findBridgeClient(records, { nickname: "WebBridge", channelId: 2 }).id, 11);
assert.equal(findBridgeClient(records, { nickname: "WebBridge", channelId: 3 }).id, 12);
assert.equal(findBridgeClient(records, { nickname: "WebBridge", channelId: 4 }).id, 13);
assert.equal(findBridgeClient(records, { nickname: "WebBridge", channelId: 99 }), null);
assert.equal(findBridgeClient(records, { nickname: "WebBridge", channelId: 0 }).id, 11);

const session = {
  id: "session-1",
  nickname: "WebBridge",
  channelId: 2,
  ts3: {
    host: "127.0.0.1",
    queryPort: 10011,
    serverPort: 9987
  }
};

assert.equal(buildBridgeLaunch("", session).diagnostic, true);
assert.equal(
  buildBridgeLaunch('C:\\bridge\\bridge.exe --host {host} --nickname "{nickname}"', session).diagnostic,
  false
);

assert.deepEqual(
  splitCommandLine('bridge.exe --server-password "" --channel-password "" --nickname "WebBridge"'),
  ["bridge.exe", "--server-password", "", "--channel-password", "", "--nickname", "WebBridge"]
);

console.log("Bridge join parser test passed.");
