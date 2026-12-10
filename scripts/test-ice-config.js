const assert = require("node:assert/strict");
const {
  DEFAULT_ICE_SERVER,
  getAdditionalHostAddresses,
  getIcePortRange,
  incrementCandidateType,
  parseIceServers
} = require("../src/voice/iceConfig");

assert.deepEqual(parseIceServers("", { useDefault: true }), [{ urls: DEFAULT_ICE_SERVER }]);
assert.deepEqual(parseIceServers("none", { useDefault: true }), []);
assert.deepEqual(parseIceServers("stun:a.example:3478, stun:b.example:3478"), [
  { urls: "stun:a.example:3478" },
  { urls: "stun:b.example:3478" }
]);
assert.deepEqual(
  parseIceServers('[{"urls":"turn:turn.example:3478","username":"user","credential":"secret"}]'),
  [{ urls: "turn:turn.example:3478", username: "user", credential: "secret" }]
);
assert.deepEqual(getIcePortRange({ WEBRTC_UDP_PORT_MIN: "41000", WEBRTC_UDP_PORT_MAX: "41100" }), [41000, 41100]);
assert.deepEqual(getIcePortRange({ WEBRTC_UDP_PORT_MIN: "50000", WEBRTC_UDP_PORT_MAX: "40000" }), [40000, 40100]);
assert.deepEqual(getAdditionalHostAddresses({ WEBRTC_PUBLIC_IP: "203.0.113.10,invalid,2001:db8::1" }), [
  "203.0.113.10",
  "2001:db8::1"
]);

const counts = {};
incrementCandidateType(counts, { candidate: "candidate:1 1 UDP 1 10.0.0.1 40000 typ host" });
incrementCandidateType(counts, { candidate: "candidate:2 1 UDP 1 203.0.113.10 40001 typ srflx" });
incrementCandidateType(counts, { candidate: "candidate:3 1 UDP 1 192.0.2.10 50000 typ relay" });
assert.deepEqual(counts, { host: 1, srflx: 1, relay: 1 });

console.log("ICE configuration test passed.");
