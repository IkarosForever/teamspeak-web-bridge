const net = require("node:net");

const DEFAULT_ICE_SERVER = "stun:stun.cloudflare.com:3478";
const DEFAULT_PORT_RANGE = [40000, 40100];

function getIceServers(env = process.env) {
  return parseIceServers(env.WEBRTC_ICE_SERVERS, { useDefault: true });
}

function parseIceServers(value, options = {}) {
  const raw = String(value || "").trim();
  if (/^(none|off|disabled)$/i.test(raw)) return [];
  if (!raw) {
    return options.useDefault === false ? [] : [{ urls: DEFAULT_ICE_SERVER }];
  }

  if (raw.startsWith("[")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("WEBRTC_ICE_SERVERS JSON must be an array.");
    return parsed.flatMap(normalizeIceServer);
  }

  return raw
    .split(",")
    .map((urls) => urls.trim())
    .filter(Boolean)
    .flatMap((urls) => normalizeIceServer({ urls }));
}

function normalizeIceServer(server) {
  if (!server || typeof server !== "object") return [];
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls
    .map((url) => String(url || "").trim())
    .filter((url) => /^(stun|stuns|turn|turns):/i.test(url))
    .map((url) => ({
      urls: url,
      ...(server.username ? { username: String(server.username) } : {}),
      ...(server.credential ? { credential: String(server.credential) } : {})
    }));
}

function getIcePortRange(env = process.env) {
  const minimum = validPort(env.WEBRTC_UDP_PORT_MIN, DEFAULT_PORT_RANGE[0]);
  const maximum = validPort(env.WEBRTC_UDP_PORT_MAX, DEFAULT_PORT_RANGE[1]);
  if (minimum >= maximum) return [...DEFAULT_PORT_RANGE];
  return [minimum, maximum];
}

function getAdditionalHostAddresses(env = process.env) {
  return String(env.WEBRTC_PUBLIC_IP || "")
    .split(",")
    .map((address) => address.trim())
    .filter((address) => net.isIP(address));
}

function candidateType(candidate) {
  if (!candidate) return "unknown";
  if (candidate.type) return String(candidate.type).toLowerCase();
  const text = String(candidate.candidate || candidate || "");
  return text.match(/\btyp\s+(host|srflx|prflx|relay)\b/i)?.[1]?.toLowerCase() || "unknown";
}

function incrementCandidateType(counts, candidate) {
  const type = candidateType(candidate);
  counts[type] = Number(counts[type] || 0) + 1;
  return type;
}

function validPort(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 65535 ? number : fallback;
}

module.exports = {
  DEFAULT_ICE_SERVER,
  DEFAULT_PORT_RANGE,
  candidateType,
  getAdditionalHostAddresses,
  getIcePortRange,
  getIceServers,
  incrementCandidateType,
  parseIceServers
};
