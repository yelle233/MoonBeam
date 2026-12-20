import { downloadSlots } from "./importConcurrency";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import zlib from "node:zlib";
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

const SUPPORTED_PROXY_ROUTE_RE = /^(PROXY|HTTP|HTTPS) ([^\s/@?#]+:\d+)$/i;

export function selectProxyRoute(raw: string): string {
  const parts = raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "DIRECT";
  for (const part of parts) {
    if (part.toUpperCase() === "DIRECT") return "DIRECT";
    if (SUPPORTED_PROXY_ROUTE_RE.test(part)) return part;
  }
  return parts[0];
}

function createProxyAgent(route: string, pool: https.AgentOptions) {
  const match = SUPPORTED_PROXY_ROUTE_RE.exec(route);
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
    route = resolveProxy ? selectProxyRoute(await resolveProxy(url.href)) : "DIRECT";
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
    if (allowExplicitLAN && explicitLAN) return direct;
    const route = resolveProxy
      ? selectProxyRoute(await resolveProxy(url.href))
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

const SAFE_HEADER_WHITELIST: Record<string, string> = {
  referer: "Referer",
  "user-agent": "User-Agent",
  accept: "Accept",
  "content-type": "Content-Type",
  authorization: "Authorization",
  cookie: "Cookie",
  "x-api-key": "X-API-Key",
};

const CUSTOM_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const BLOCKED_CUSTOM_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "upgrade",
  "via",
  "accept-encoding",
]);
const CROSS_ORIGIN_KEPT_HEADERS = new Set(["referer", "user-agent", "accept", "content-type"]);

const MAX_SAFE_REDIRECTS = 5;
const DEFAULT_SAFE_HTTP_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_SAFE_HTTP_TIMEOUT_MS = 30_000;

export interface SafeHttpRequestOptions {
  url: string;
  method?: "GET" | "HEAD" | "POST";
  body?: string | Buffer;
  headers?: Record<string, string>;
  allowCustomHeaders?: boolean;
  etag?: string;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  resolveProxy?: ProxyResolver;
  explicitLanOrigin?: string;
  checkHostSafety?: typeof checkSiteHostSafety;
  createConnection?: typeof createSiteConnection;
}

export interface SafeHttpResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  bytes: Buffer;
  notModified?: boolean;
}

function sanitizeHeaderVal(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

function filterWhitelistedHeaders(
  raw?: Record<string, string>,
  allowCustomHeaders = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") continue;
    const lower = k.trim().toLowerCase();
    const canonical =
      SAFE_HEADER_WHITELIST[lower] ??
      (allowCustomHeaders && CUSTOM_HEADER_NAME_RE.test(k.trim()) && !BLOCKED_CUSTOM_HEADERS.has(lower)
        ? k.trim()
        : undefined);
    if (!canonical) continue;
    const cleaned = sanitizeHeaderVal(v);
    if (cleaned) out[canonical] = cleaned;
  }
  return out;
}

function normalizeIncomingHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === "string") {
      out[k.toLowerCase()] = v;
    } else if (Array.isArray(v) && v.length > 0) {
      out[k.toLowerCase()] = v.join(", ");
    }
  }
  return out;
}

async function readSafeDecodedBody(
  res: http.IncomingMessage,
  limit: number,
  label: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const enc = res.headers["content-encoding"]?.split(",", 1)[0].trim().toLowerCase();
  const decoder =
    enc === "gzip" || enc === "x-gzip"
      ? zlib.createGunzip({ maxOutputLength: limit + 1 })
      : enc === "deflate"
        ? zlib.createInflate({ maxOutputLength: limit + 1 })
        : enc === "br"
          ? zlib.createBrotliDecompress({ maxOutputLength: limit + 1 })
          : null;
  if (enc && enc !== "identity" && !decoder) {
    res.destroy();
    throw new Error(`不支持的响应压缩格式：${enc}`);
  }

  const onAbort = () => {
    const err = signal?.reason instanceof Error ? signal.reason : new Error("请求已取消");
    res.destroy(err);
    decoder?.destroy(err);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) {
    signal.removeEventListener("abort", onAbort);
    const err = signal.reason instanceof Error ? signal.reason : new Error("请求已取消");
    res.destroy();
    decoder?.destroy();
    throw err;
  }

  let rawBytes = 0;
  let stream: AsyncIterable<Buffer> = res;
  if (decoder) {
    res.on("data", (chunk: Buffer) => {
      rawBytes += chunk.length;
      if (rawBytes > limit) {
        const err = new Error(`响应体过大（超过限制）：${label}`);
        res.destroy(err);
        decoder.destroy(err);
      }
    });
    res.once("error", (err) => decoder.destroy(err));
    res.pipe(decoder);
    stream = decoder;
  }

  const parts: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > limit) {
        throw new Error(`响应体过大（超过限制）：${label}`);
      }
      parts.push(chunk as Buffer);
    }
  } catch (err) {
    res.destroy();
    decoder?.destroy();
    if (err instanceof Error && (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_SMALL") {
      throw new Error(`响应体过大（超过限制）：${label}`);
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    decoder?.destroy();
  }
  return Buffer.concat(parts);
}

/**
 * Fetches an HTTP/HTTPS resource with SSRF host safety checks on every hop,
 * whitelisted request headers, manual redirect following (<= 5 hops), and
 * explicit stripping of `Authorization` and `Cookie` on cross-origin redirects.
 */
export async function fetchSafeHttpResponse(
  options: SafeHttpRequestOptions,
): Promise<SafeHttpResponse> {
  const maxBytes = options.maxBytes ?? DEFAULT_SAFE_HTTP_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SAFE_HTTP_TIMEOUT_MS;
  const hostSafety = options.checkHostSafety ?? checkSiteHostSafety;
  const connFactory = options.createConnection ?? createSiteConnection;

  let currentUrl: URL;
  try {
    currentUrl = new URL(options.url);
  } catch {
    throw denied();
  }
  if (!["http:", "https:"].includes(currentUrl.protocol) || currentUrl.username || currentUrl.password) {
    throw denied();
  }

  let activeMethod: "GET" | "HEAD" | "POST" = options.method ?? "GET";
  let activeBody: Buffer | undefined =
    activeMethod === "POST" && options.body !== undefined
      ? typeof options.body === "string"
        ? Buffer.from(options.body, "utf8")
        : options.body
      : undefined;
  const activeHeaders = filterWhitelistedHeaders(options.headers, options.allowCustomHeaders === true);
  let activeEtag = options.etag?.trim() ? sanitizeHeaderVal(options.etag) : undefined;
  const safetyCache = new Map<string, Promise<boolean>>();
  const sharedProxies = new Map<string, HttpsProxyAgent<string>>();
  const ownedAgents = new Set<http.Agent>();

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([timeoutSignal, options.signal])
    : timeoutSignal;

  try {
    for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop++) {
      combinedSignal.throwIfAborted();

      const safe = await hostSafety(
        currentUrl,
        options.resolveProxy,
        combinedSignal,
        options.explicitLanOrigin,
        safetyCache,
      );
      if (!safe) {
        throw denied();
      }

      const allowExplicitLAN = Boolean(
        options.explicitLanOrigin && currentUrl.origin === options.explicitLanOrigin,
      );
      const getConn = connFactory(
        currentUrl,
        options.resolveProxy,
        allowExplicitLAN,
        sharedProxies,
      );
      const reqOpts = await getConn(currentUrl, combinedSignal);
      if (
        !options.createConnection &&
        reqOpts.agent &&
        typeof reqOpts.agent === "object" &&
        typeof (reqOpts.agent as http.Agent).destroy === "function" &&
        !Array.from(sharedProxies.values()).includes(reqOpts.agent as HttpsProxyAgent<string>)
      ) {
        ownedAgents.add(reqOpts.agent as http.Agent);
      }

      const outgoingHeaders: Record<string, string> = {
        ...activeHeaders,
        ...(activeBody
          ? {
              "Content-Length": String(activeBody.length),
              "Content-Type": activeHeaders["Content-Type"] ?? "application/json",
            }
          : {}),
        ...(activeEtag ? { "If-None-Match": activeEtag } : {}),
        "Accept-Encoding": "gzip, deflate, br",
        Connection: "close",
        Host: currentUrl.host,
      };

      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const req = (currentUrl.protocol === "https:" ? https : http).request(
          currentUrl,
          {
            ...reqOpts,
            method: activeMethod,
            signal: combinedSignal,
            headers: outgoingHeaders,
          },
          resolve,
        );
        req.once("error", reject);
        req.end(activeBody);
      });

      const status = res.statusCode ?? 0;
      const respHeaders = normalizeIncomingHeaders(res.headers);
      const location = res.headers.location;

      if ([301, 302, 303, 307, 308].includes(status) && location) {
        res.destroy();
        if (hop >= MAX_SAFE_REDIRECTS) {
          throw new Error("重定向次数过多");
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw denied();
        }
        if (
          !["http:", "https:"].includes(nextUrl.protocol) ||
          nextUrl.username ||
          nextUrl.password
        ) {
          throw denied();
        }
        if (nextUrl.origin !== currentUrl.origin) {
          for (const name of Object.keys(activeHeaders)) {
            if (!CROSS_ORIGIN_KEPT_HEADERS.has(name.toLowerCase())) delete activeHeaders[name];
          }
          activeEtag = undefined;
        }
        if (activeMethod === "POST" && [301, 302, 303].includes(status)) {
          activeMethod = "GET";
          activeBody = undefined;
          delete activeHeaders["Content-Type"];
        }
        if (status === 303 && activeMethod === "HEAD") {
          activeMethod = "GET";
        }
        currentUrl = nextUrl;
        continue;
      }

      if (status === 304) {
        res.resume();
        return {
          status,
          url: currentUrl.toString(),
          headers: respHeaders,
          bytes: Buffer.alloc(0),
          notModified: true,
        };
      }

      if (activeMethod === "HEAD") {
        res.resume();
        return {
          status,
          url: currentUrl.toString(),
          headers: respHeaders,
          bytes: Buffer.alloc(0),
        };
      }

      const contentLen = Number(res.headers["content-length"]);
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        res.destroy();
        throw new Error(`响应体过大（超过限制）：${currentUrl.toString()}`);
      }

      const bytes = await readSafeDecodedBody(
        res,
        maxBytes,
        currentUrl.toString(),
        combinedSignal,
      );
      return {
        status,
        url: currentUrl.toString(),
        headers: respHeaders,
        bytes,
      };
    }

    throw new Error("重定向次数过多");
  } finally {
    for (const agent of ownedAgents) {
      agent.destroy();
    }
    ownedAgents.clear();
    for (const proxy of sharedProxies.values()) {
      proxy.destroy();
    }
    sharedProxies.clear();
  }
}
