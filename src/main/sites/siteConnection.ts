import { downloadSlots } from "./importConcurrency";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { HttpsProxyAgent } from "https-proxy-agent";

export type ProxyResolver = (url: string) => Promise<string>;

const reserved = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  reserved.addSubnet(ip, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [ip, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reserved.addSubnet(ip, bits, "ipv6");
export function publicIP(ip: string) {
  return isIP(ip) === 4
    ? !reserved.check(ip, "ipv4")
    : isIP(ip) === 6 &&
        globalV6.check(ip, "ipv6") &&
        !reserved.check(ip, "ipv6");
}

// Only a literal LAN address chosen as the site's origin is authorized. A DNS
// answer, image or redirect cannot grant the same permission to another host.
const lan = new BlockList();
lan.addSubnet("10.0.0.0", 8);
lan.addSubnet("172.16.0.0", 12);
lan.addSubnet("192.168.0.0", 16);
lan.addSubnet("fc00::", 7, "ipv6");
const fakeRange = new BlockList();
fakeRange.addSubnet("198.18.0.0", 15);
const denied = () => new Error("仅支持公网域名或直接指定的局域网 IP 地址");

// Only used for all-Fake-IP DNS answers on an explicitly proxied public name.
// Bootstrap the fixed resolver by public IP; verify its TLS certificate as dns.google.
function resolvePublicIPv4Once(
  host: string,
  proxy: HttpsProxyAgent<string>,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((ok, fail) => {
    const req = https.get(
      `https://8.8.8.8/resolve?type=A&name=${encodeURIComponent(host)}`,
      {
        agent: proxy,
        servername: "dns.google",
        headers: { host: "dns.google", accept: "application/dns-json" },
        signal,
      },
      async (res) => {
        try {
          if (res.statusCode !== 200)
            throw new Error(`DNS HTTP ${res.statusCode}`);
          let text = "";
          res.setEncoding("utf8");
          for await (const part of res) {
            text += part;
            if (text.length > 65536) throw new Error("DNS response too large");
          }
          const result = JSON.parse(text);
          const addresses: string[] = (result.Answer ?? [])
            .filter((r: { type: number }) => r.type === 1)
            .map((r: { data: string }) => r.data);
          if (
            result.Status !== 0 ||
            !addresses.length ||
            !addresses.every((ip) => isIP(ip) === 4 && publicIP(ip))
          )
            throw denied();
          ok(addresses[0]);
        } catch (err) {
          fail(err);
        } finally {
          if (!res.readableEnded) res.destroy();
        }
      },
    );
    req.once("error", fail);
  });
}

async function resolvePublicIPv4(
  host: string,
  proxy: HttpsProxyAgent<string>,
  signal: AbortSignal,
): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await resolvePublicIPv4Once(host, proxy, signal);
    } catch (error) {
      const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
      const transient =
        error instanceof Error &&
        ((code && ["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN"].includes(code)) ||
          /socket hang up|TLS connection was established|network socket disconnected/i.test(
            error.message,
          ));
      if (!transient || signal.aborted || attempt === 2) throw error;
      await delay(150 * (attempt + 1), undefined, { signal });
    }
  }
  throw denied();
}

function isExplicitLanHost(root: URL, target: URL) {
  if (target.origin !== root.origin) return false;
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  return family === 4
    ? lan.check(host, "ipv4")
    : family === 6 && lan.check(host, "ipv6") && !host.startsWith("::ffff:");
}

function createProxyAgent(route: string, pool: https.AgentOptions) {
  const match = /^(PROXY|HTTP|HTTPS) ([^\s/@?#]+:\d+)$/i.exec(route);
  if (!match)
    throw new Error(`暂不支持此系统代理类型：${route.split(" ")[0]}`);
  return match[1].toUpperCase() === "HTTPS"
    ? new HttpsProxyAgent(`https://${match[2]}` as const, pool)
    : new HttpsProxyAgent(`http://${match[2]}` as const, pool);
}

/**
 * Verifies a URL does not target private, loopback, or reserved addresses
 * unless it matches the user-selected explicit LAN site origin.
 */
export async function checkSiteHostSafety(
  url: URL,
  resolveProxy?: ProxyResolver,
  signal?: AbortSignal,
  explicitLanOrigin?: string,
  cache?: Map<string, Promise<boolean>>,
): Promise<boolean> {
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const explicitLAN =
    Boolean(explicitLanOrigin) &&
    explicitLanOrigin === url.origin &&
    (family === 4
      ? lan.check(host, "ipv4")
      : family === 6 && lan.check(host, "ipv6") && !host.startsWith("::ffff:"));
  if (family) return publicIP(host) || explicitLAN;

  let route = "DIRECT";
  try {
    route = resolveProxy
      ? (await resolveProxy(url.href)).split(";")[0].trim()
      : "DIRECT";
  } catch {
    return false;
  }
  const cacheKey = `${url.origin}|${route}`;
  const existing = cache?.get(cacheKey);
  if (existing) return existing;

  const check = (async () => {
    try {
      const rows = await dns.promises.lookup(host, { all: true });
      if (rows.length && rows.every((r) => publicIP(r.address))) return true;
      if (
        route !== "DIRECT" &&
        rows.length &&
        rows.every((r) => r.family === 4 && fakeRange.check(r.address))
      ) {
        const agent = createProxyAgent(route, { keepAlive: false, maxSockets: 2 });
        try {
          await resolvePublicIPv4(
            host,
            agent,
            signal ?? AbortSignal.timeout(15_000),
          );
          return true;
        } finally {
          agent.destroy();
        }
      }
      return false;
    } catch {
      return false;
    }
  })();
  cache?.set(cacheKey, check);
  return check;
}

export function createSiteConnection(
  root: URL,
  resolveProxy?: ProxyResolver,
  allowExplicitLAN = true,
  proxies = new Map<string, HttpsProxyAgent<string>>(),
) {
  const host = root.hostname.replace(/^\[|\]$/g, ""),
    family = isIP(host);
  const explicitLAN = isExplicitLanHost(root, root);
  // Pools are scoped by proxy route across this import;
  // idle sockets are unreferenced and released when the worker exits.
  const pool = { keepAlive: true, maxSockets: downloadSlots, maxFreeSockets: downloadSlots };
  const direct: https.RequestOptions = {
    agent:
      root.protocol === "https:" ? new https.Agent(pool) : new http.Agent(pool),
    lookup(name, options, callback) {
      dns.lookup(name, { all: true }, (error, rows) => {
        if (error || !rows.length || rows.some((r) => !publicIP(r.address))) {
          callback(error ?? denied(), "", 0);
          return;
        }
        if (options.all) callback(null, rows);
        else callback(null, rows[0].address, rows[0].family);
      });
    },
  };
  const pins = new Map<string, Promise<string>>(); // One immutable target per system proxy for this import.
  return async (
    url: URL,
    signal: AbortSignal,
  ): Promise<https.RequestOptions> => {
    if (
      url.origin !== root.origin ||
      (family && !publicIP(host) && !(allowExplicitLAN && explicitLAN))
    )
      throw denied();
    const route = resolveProxy
      ? (await resolveProxy(url.href)).split(";")[0].trim()
      : "DIRECT";
    if (route === "DIRECT") return direct;
    let proxy = proxies.get(route);
    if (!proxy) {
      proxy = createProxyAgent(route, pool);
      proxies.set(route, proxy);
    }
    let pin = pins.get(route);
    if (!family && !pin) {
      const agent = proxy;
      pin = (async () => {
        const rows = await dns.promises.lookup(host, { all: true });
        if (rows.length && rows.every((r) => publicIP(r.address))) return rows[0].address;
        if (rows.length && rows.every((r) => r.family === 4 && fakeRange.check(r.address))) {
          try { return await resolvePublicIPv4(host, agent, signal); }
          catch (err) { throw new Error(`系统代理下无法验证 ${host} 的公网地址：${(err as Error).message}`); }
        }
        throw denied();
      })().catch(err => { pins.delete(route); throw err; });
      pins.set(route, pin);
    }
    const address = family ? host : await pin!;
    // CONNECT the checked numeric address. The original name stays on HTTP Host and TLS SNI.
    return {
      hostname: address,
      agent: proxy,
      ...(family ? {} : { servername: host }),
    };
  };
}
