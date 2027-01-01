export type Profile = {
  id: string;
  name: string;
  protocol: string;
  server: string;
  port: number;
  outbound: Record<string, unknown>;
  isDirect?: boolean;
};

const decode64 = (value: string): string => {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};
const decodeMaybe = (value: string) => {
  try { return decode64(decodeURIComponent(value)); } catch { return decodeURIComponent(value); }
};
const makeId = () => crypto.randomUUID();
const displayName = (url: URL, fallback: string) => {
  const hash = decodeURIComponent(url.hash.slice(1)).trim();
  return hash || fallback || url.hostname;
};

export function directProfile(): Profile {
  return { id: "direct-test", name: "Direct test", protocol: "DIRECT", server: "Local", port: 0, isDirect: true,
    outbound: { type: "direct", tag: "proxy" } };
}

function fromVless(raw: string): Profile {
  const u = new URL(raw);
  const q = u.searchParams;
  const security = q.get("security") || "none";
  const out: Record<string, any> = { type: "vless", tag: "proxy", server: u.hostname, server_port: Number(u.port || 443), uuid: decodeURIComponent(u.username), flow: q.get("flow") || undefined };
  if (security === "tls" || security === "reality") {
    out.tls = { enabled: true, server_name: q.get("sni") || q.get("servername") || u.hostname,
      insecure: ["1", "true"].includes((q.get("allowInsecure") || "false").toLowerCase()),
      alpn: q.get("alpn")?.split(",").filter(Boolean),
      utls: q.get("fp") ? { enabled: true, fingerprint: q.get("fp") } : undefined };
    if (security === "reality") out.tls.reality = { enabled: true, public_key: q.get("pbk") || "", short_id: q.get("sid") || "" };
  }
  const type = q.get("type") || "tcp";
  if (type === "ws") out.transport = { type: "ws", path: q.get("path") || "/", headers: q.get("host") ? { Host: q.get("host") } : undefined };
  if (type === "grpc") out.transport = { type: "grpc", service_name: q.get("serviceName") || q.get("service_name") || "" };
  if (type === "httpupgrade") out.transport = { type: "httpupgrade", path: q.get("path") || "/", host: q.get("host") || undefined };
  return { id: makeId(), name: displayName(u, "VLESS · " + u.hostname), protocol: "VLESS", server: u.hostname, port: Number(u.port || 443), outbound: out };
}

function fromVmess(raw: string): Profile {
  const payload = raw.slice("vmess://".length).split("#")[0].split("?")[0];
  const data = JSON.parse(decodeMaybe(payload));
  const server = String(data.add || data.address || "");
  const port = Number(data.port || 443);
  const tls = String(data.tls || "").toLowerCase() === "tls";
  const out: Record<string, any> = { type: "vmess", tag: "proxy", server, server_port: port, uuid: String(data.id || ""), security: String(data.scy || "auto"), alter_id: Number(data.aid || 0) };
  if (tls) out.tls = { enabled: true, server_name: String(data.sni || data.host || server) };
  const net = String(data.net || "tcp");
  if (net === "ws") out.transport = { type: "ws", path: String(data.path || "/"), headers: data.host ? { Host: String(data.host) } : undefined };
  if (net === "grpc") out.transport = { type: "grpc", service_name: String(data.path || "") };
  if (!server || !out.uuid) throw new Error("VMess link is missing its server or UUID.");
  return { id: makeId(), name: String(data.ps || "VMess · " + server), protocol: "VMESS", server, port, outbound: out };
}

function fromTrojan(raw: string): Profile {
  const u = new URL(raw);
  const out: Record<string, any> = { type: "trojan", tag: "proxy", server: u.hostname, server_port: Number(u.port || 443), password: decodeURIComponent(u.password || u.username) };
  const sni = u.searchParams.get("sni");
  out.tls = { enabled: true, server_name: sni || u.hostname, insecure: ["1", "true"].includes((u.searchParams.get("allowInsecure") || "").toLowerCase()) };
  const type = u.searchParams.get("type");
  if (type === "ws") out.transport = { type: "ws", path: u.searchParams.get("path") || "/", headers: u.searchParams.get("host") ? { Host: u.searchParams.get("host") } : undefined };
  if (!out.password) throw new Error("Trojan link is missing its password.");
  return { id: makeId(), name: displayName(u, "Trojan · " + u.hostname), protocol: "TROJAN", server: u.hostname, port: Number(u.port || 443), outbound: out };
}

function fromShadowsocks(raw: string): Profile {
  const body = raw.slice("ss://".length);
  const hashAt = body.indexOf("#");
  const label = hashAt >= 0 ? decodeURIComponent(body.slice(hashAt + 1)) : "";
  const noHash = hashAt >= 0 ? body.slice(0, hashAt) : body;
  let method = "", password = "", server = "", port = 0;
  if (noHash.includes("@")) {
    const at = noHash.lastIndexOf("@");
    let auth = noHash.slice(0, at);
    const address = noHash.slice(at + 1);
    if (!auth.includes(":")) auth = decodeMaybe(auth);
    const colon = auth.indexOf(":");
    if (colon < 0) throw new Error("Invalid Shadowsocks credentials.");
    method = decodeURIComponent(auth.slice(0, colon)); password = decodeURIComponent(auth.slice(colon + 1));
    const parsed = new URL("http://" + address);
    server = parsed.hostname; port = Number(parsed.port);
  } else {
    const decoded = decodeMaybe(noHash);
    const at = decoded.lastIndexOf("@");
    const colon = decoded.indexOf(":");
    if (at < 0 || colon < 0) throw new Error("Invalid Shadowsocks link.");
    method = decoded.slice(0, colon); password = decoded.slice(colon + 1, at);
    const parsed = new URL("http://" + decoded.slice(at + 1)); server = parsed.hostname; port = Number(parsed.port);
  }
  if (!method || !password || !server || !port) throw new Error("Shadowsocks link is missing method, password, server or port.");
  return { id: makeId(), name: label || "Shadowsocks · " + server, protocol: "SS", server, port, outbound: { type: "shadowsocks", tag: "proxy", server, server_port: port, method, password } };
}

function fromHttpSocks(raw: string): Profile {
  const u = new URL(raw);
  const scheme = u.protocol.replace(":", "").toLowerCase();
  const protocol = scheme === "socks" || scheme === "socks5" ? "SOCKS" : scheme.toUpperCase();
  const type = protocol === "SOCKS" ? "socks" : scheme;
  const server = u.hostname;
  const port = Number(u.port || (scheme === "https" ? 443 : scheme === "http" ? 80 : 1080));
  const out: Record<string, any> = { type, tag: "proxy", server, server_port: port };
  if (u.username) out.username = decodeURIComponent(u.username);
  if (u.password) out.password = decodeURIComponent(u.password);
  if (scheme === "https") out.tls = { enabled: true, server_name: u.hostname };
  return { id: makeId(), name: displayName(u, protocol + " · " + server), protocol, server, port, outbound: out };
}

export function parseShareLink(rawInput: string): Profile {
  const raw = rawInput.trim();
  if (!raw) throw new Error("Paste a proxy share link first.");
  const scheme = raw.slice(0, raw.indexOf(":")).toLowerCase();
  if (scheme === "vless") return fromVless(raw);
  if (scheme === "vmess") return fromVmess(raw);
  if (scheme === "trojan") return fromTrojan(raw);
  if (scheme === "ss") return fromShadowsocks(raw);
  if (["socks", "socks5", "http", "https"].includes(scheme)) return fromHttpSocks(raw);
  throw new Error("Unsupported link. Supported: VLESS, VMess, Trojan, Shadowsocks, SOCKS, HTTP and HTTPS.");
}

export function buildSingBoxConfig(profile: Profile, mode: 'direct' | 'system-proxy' | 'tun' = 'direct'): string {
  const proxy = mode === "direct" || profile.isDirect ? { type: "direct", tag: "proxy" } : { ...profile.outbound, tag: "proxy" };
  const config = {
    log: { level: "info" },
    inbounds: [
      ...(mode === "tun" ? [{ type: "tun", tag: "elio-tun", interface_name: "ELIO-TUN", address: ["172.19.0.1/30"], auto_route: true, strict_route: false, route_exclude_address: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16"], stack: "system" }] : []),
      { type: "mixed", tag: "local-mixed", listen: "127.0.0.1", listen_port: 2080 }
    ],
    outbounds: [proxy, { type: "direct", tag: "direct" }, { type: "block", tag: "block" }],
    dns: { servers: [{ type: "local", tag: "local" }], final: "local", strategy: "prefer_ipv4" },
    route: {
      rules: [
        { protocol: ["dns"], outbound: "direct" },
        { ip_is_private: true, outbound: "direct" },
        { domain_suffix: [".local", ".lan"], outbound: "direct" }
      ],
      final: "proxy",
      auto_detect_interface: true
    }
  };
  return JSON.stringify(config, null, 2);
}
