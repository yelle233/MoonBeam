import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { isIP } from "node:net";
import type { HttpsProxyAgent } from "https-proxy-agent";
import { createSiteConnection, publicIP, type ProxyResolver } from "./siteConnection";
import { downloadSlots, limitActive, waitWithSignal } from "./importConcurrency";
import { imageExtension } from "./siteImage";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface Resource {
  stamp: string;
  bytes?: Buffer;
  basePath?: string;
  imageExt?: string;
  imageMime?: string;
}
export interface SiteRenderRequest {
  url: string;
  scopeOrigin: string;
  scopePrefix?: string;
  readySelector?: string;
  expandSelector?: string;
  settleMs?: number;
}
export interface SiteRenderResult {
  html: string;
  finalUrl: string;
}
export type SiteRenderFn = (req: SiteRenderRequest) => Promise<SiteRenderResult>;
export interface SiteSource {
  root: string;
  /** The same origin and transport limits with a shorter path scope. HTTP only. */
  rebase?(pathname: string): SiteSource;
  openEntry?(): Promise<{ source: SiteSource; resource: Resource }>;
  followEntryRedirect?(
    href: string,
    fromHref?: string,
  ): Promise<{ source: SiteSource; resource: Resource }>;
  readEntry?(): Promise<Resource>;
  readFallbackEntry?(): Promise<Resource>;
  readSitemap(childUrl?: string): Promise<Resource>;
  externalImages: {
    resolve(src: string): string | null;
    read(url: string, previous?: string): Promise<Resource>;
  };
  originImages?: {
    resolve(page: string, src: string): string | null;
    read(url: string, previous?: string): Promise<Resource>;
  };
  resolve(
    page: string,
    href: string,
  ): { relative: string; fragment: string } | null;
  exists(relative: string): Promise<boolean>;
  probe?(relative: string): Promise<string | null>;
  read(relative: string, previous?: string): Promise<Resource>;
}

const localBase = new URL("https://local.invalid/");
export const encodePath = (p: string) =>
  p.split("/").map(encodeURIComponent).join("/");
function safePath(url: URL) {
  // Encoded separators (including double encoding) are interpreted differently by static servers.
  return (
    !/%(?:2f|5c|25|00)/i.test(url.pathname) &&
    !/[\\\x00-\x1f]/.test(decodeURIComponent(url.pathname))
  );
}
export function inScope(root: URL, url: URL) {
  return (
    url.origin === root.origin &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith(root.pathname) &&
    safePath(url)
  );
}
function relativePath(root: URL, url: URL) {
  return (
    decodeURIComponent(url.pathname.slice(root.pathname.length)) +
    (url.pathname.endsWith("/") ? "index.html" : "")
  );
}
export function resolveSiteRef(root: URL, page: string, href: string) {
  try {
    const url = new URL(href, new URL(encodePath(page), root));
    return inScope(root, url)
      ? {
          relative: relativePath(root, url),
          fragment: decodeURIComponent(url.hash.slice(1)),
        }
      : null;
  } catch {
    return null;
  }
}
const notFound = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === "ENOENT";

export async function localSiteSource(directory: string, resolveProxy?: ProxyResolver): Promise<SiteSource> {
  const root = await fs.realpath(directory);
  const file = async (relative: string) => {
    const candidate = path.resolve(root, relative);
    const inside = (p: string) => {
      const r = path.relative(root, p);
      return (
        r && r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)
      );
    };
    if (!inside(candidate)) throw new Error("文档站引用超出所选目录");
    const actual = await fs.realpath(candidate);
    if (!inside(actual)) throw new Error("文档站引用超出所选目录");
    return actual;
  };
  const transport = createHttpTransport(resolveProxy);
  const source: SiteSource = {
    root,
    readSitemap(child?: string) {
      if (!child) return source.read("sitemap.xml");
      const rel = child.startsWith("http")
        ? decodeURIComponent(new URL(child).pathname).replace(/^\/+/, "")
        : child.replace(/^\/+/, "");
      if (!/\.xml$/i.test(rel)) throw new Error("请求超出文档站 sitemap 范围");
      return source.read(rel);
    },
    externalImages: externalImageReader(localBase, transport),
    resolve: (p, href) => resolveSiteRef(localBase, p, href),
    async exists(p) {
      try {
        return (await fs.stat(await file(p))).isFile();
      } catch (e) {
        if (notFound(e)) return false;
        throw e;
      }
    },
    async read(p, previous) {
      const target = await file(p),
        info = await fs.stat(target, { bigint: true });
      const stamp = `${info.size}:${info.mtimeNs}`;
      return {
        stamp,
        bytes: previous === stamp ? undefined : await fs.readFile(target),
      };
    },
  };
  return source;
}

const maxBytes = 32 * 1024 * 1024;
type RequestKind = "page" | "entry" | "origin-image" | "external-image" | "sitemap";

function isTransientNetworkError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (code && ["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN"].includes(code))
    return true;
  return /socket hang up|TLS connection was established|network socket disconnected|premature close/i.test(
    error.message,
  );
}

async function readDecodedBody(
  res: http.IncomingMessage,
  limit: number,
  label: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const enc = res.headers["content-encoding"]
    ?.split(",", 1)[0]
    .trim()
    .toLowerCase();
  const decoder =
    enc === "gzip" || enc === "x-gzip"
      ? zlib.createGunzip({ maxOutputLength: limit + 1 })
      : enc === "deflate"
        ? zlib.createInflate({ maxOutputLength: limit + 1 })
        : enc === "br"
          ? zlib.createBrotliDecompress({ maxOutputLength: limit + 1 })
          : null;
  if (enc && enc !== "identity" && !decoder) {
    throw new Error(`不支持的响应压缩格式：${enc}`);
  }
  const onAbort = () => {
    const err = signal?.reason instanceof Error ? signal.reason : new Error("请求已取消");
    res.destroy(err);
    decoder?.destroy(err);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  let rawBytes = 0;
  let stream: AsyncIterable<Buffer> = res;
  if (decoder) {
    res.on("data", (chunk: Buffer) => {
      rawBytes += chunk.length;
      if (rawBytes > limit) {
        const err = new Error(`文档站资源过大：${label}`);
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
      if (total > limit) throw new Error(`文档站资源过大：${label}`);
      parts.push(chunk as Buffer);
    }
  } catch (err) {
    decoder?.destroy();
    if (
      err instanceof Error &&
      (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_SMALL"
    ) {
      throw new Error(`文档站资源过大：${label}`);
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    decoder?.destroy();
  }
  return Buffer.concat(parts);
}

function createHttpTransport(resolveProxy?: ProxyResolver, importSignal?: AbortSignal) {
  const connections = new Map<string, ReturnType<typeof createSiteConnection>>();
  const sharedProxies = new Map<string, HttpsProxyAgent<string>>();
  const run = limitActive(downloadSlots);
  type OriginThrottle = {
    until: number;
    active: number;
    limit: number;
    successStreak: number;
    waiters: (() => void)[];
  };
  const HEALTHY_ORIGIN_SLOTS = 8;
  const RECOVERED_ORIGIN_SLOTS = 4;
  const RECOVERY_STREAK = 20;
  const originStates = new Map<string, OriginThrottle>();
  const throttledOrigins = new Set<string>();
  function getOriginState(origin: string): OriginThrottle {
    let state = originStates.get(origin);
    if (!state) {
      state = { until: 0, active: 0, limit: HEALTHY_ORIGIN_SLOTS, successStreak: 0, waiters: [] };
      originStates.set(origin, state);
    }
    return state;
  }
  function noteOriginSuccess(origin: string) {
    if (!throttledOrigins.has(origin)) return;
    const state = getOriginState(origin);
    if (state.limit >= RECOVERED_ORIGIN_SLOTS) return;
    state.successStreak++;
    if (state.successStreak >= RECOVERY_STREAK) {
      state.successStreak = 0;
      state.limit = Math.min(RECOVERED_ORIGIN_SLOTS, state.limit * 2);
      while (state.active < state.limit && state.waiters.length > 0) {
        state.active++;
        state.waiters.shift()!();
      }
    }
  }
  async function acquireOriginTurn(
    origin: string,
    signal: AbortSignal,
    priority = false,
  ) {
    const state = getOriginState(origin);
    if (state.active >= state.limit) {
      let waiter!: () => void;
      let acquired = false;
      await waitWithSignal(
        new Promise<void>((resolve) => {
          waiter = () => {
            acquired = true;
            resolve();
          };
          if (priority) state.waiters.unshift(waiter);
          else state.waiters.push(waiter);
        }),
        signal,
      ).catch((err) => {
        const idx = state.waiters.indexOf(waiter);
        if (idx >= 0) state.waiters.splice(idx, 1);
        else if (acquired) {
          const next = state.active <= state.limit ? state.waiters.shift() : undefined;
          if (next) next();
          else state.active = Math.max(0, state.active - 1);
        }
        throw err;
      });
    } else {
      state.active++;
    }
    const release = () => {
      if (state.active <= state.limit) {
        const next = state.waiters.shift();
        if (next) {
          next();
          return;
        }
      }
      state.active = Math.max(0, state.active - 1);
      while (state.active < state.limit && state.waiters.length > 0) {
        state.active++;
        state.waiters.shift()!();
      }
    };
    try {
      const now = performance.now();
      const targetAt = Math.max(state.until, now);
      if (throttledOrigins.has(origin)) {
        const paceMs = state.limit <= 1 ? 120 : state.limit === 2 ? 60 : 0;
        if (paceMs > 0) state.until = targetAt + paceMs;
      }
      if (targetAt > now) await delay(targetAt - now, undefined, { signal });
      return release;
    } catch (err) {
      release();
      throw err;
    }
  }
  async function request(
    scopeRoot: URL,
    initialUrl: URL,
    label: string,
    method: "HEAD" | "GET",
    previous: string | undefined,
    kind: RequestKind,
    allowed: (url: URL) => boolean,
  ): Promise<Resource> {
    let url = initialUrl;
    const imageKind = kind === "external-image" || kind === "origin-image";
    const limit = imageKind ? 8 * 1024 * 1024 : maxBytes;
    const notModified = previous
      ? (JSON.parse(previous) as [string, string, string])
      : null;
    for (let hop = 0; hop <= 5; hop++) {
      if (!allowed(url))
        throw Object.assign(new Error("请求超出文档站来源或路径范围"), {
          code: "ERR_OUT_OF_SCOPE",
        });
      const headers: Record<string, string> = { "Accept-Encoding": "gzip, deflate, br" };
      if (notModified?.[0] === url.href) {
        if (notModified[1] === "etag")
          headers["If-None-Match"] = notModified[2];
        if (notModified[1] === "date")
          headers["If-Modified-Since"] = notModified[2];
      }
      let redirected = false;
      type AttemptOutcome =
        | { resource: Resource }
        | { redirect: URL }
        | { fallbackGet: true };
      const executeAttempt = async (signal: AbortSignal, attempt: number): Promise<AttemptOutcome> => {
        const allowLan = kind !== "external-image" && url.origin === scopeRoot.origin;
        const connKey = `${url.origin}|${allowLan ? "lan" : "pub"}`;
        let connection = connections.get(connKey);
        if (!connection) {
          connection = createSiteConnection(
            url,
            resolveProxy,
            allowLan,
            sharedProxies,
          );
          connections.set(connKey, connection);
        }
        const options = await waitWithSignal(connection(url, signal), signal);
        const releaseOriginTurn = await acquireOriginTurn(
          url.origin,
          signal,
          attempt > 0,
        );
        let res: http.IncomingMessage;
        try {
          res = await new Promise<http.IncomingMessage>((ok, fail) => {
            const req = (url.protocol === "https:" ? https : http).request(
              url,
              {
                ...options,
                method,
                signal,
                headers: { ...headers, host: url.host },
              },
              ok,
            );
            req.once("error", fail);
            req.end();
          });
        } catch (err) {
          releaseOriginTurn();
          throw err;
        }
        const status = res.statusCode;
        try {
          const redirect = status && [301, 302, 303, 307, 308].includes(status) && res.headers.location;
          // Sitemap discovery tries each permitted directory itself. A redirect is a
          // miss at this location (some sites redirect back to an earlier 404).
          if (status === 404 || status === 410 || (kind === "sitemap" && redirect))
            throw Object.assign(new Error(`找不到文档站资源：${label}`), {
              code: "ENOENT",
            });
          if (redirect) return { redirect: new URL(redirect, url) };
          if (
            (status === 403 || status === 429 || status === 503) &&
            String(res.headers["cf-mitigated"] ?? "").toLowerCase().includes("challenge")
          ) {
            throw new Error(`文档站启用了反爬或人机验证，无法直接抓取：${label}`);
          }
          if (
            status === 429 ||
            (!imageKind && (status === 502 || status === 503 || status === 504))
          ) {
            const rawRetry = res.headers["retry-after"]?.trim();
            const retrySec = rawRetry ? Number(rawRetry) : NaN;
            const waitMs =
              Number.isFinite(retrySec) && retrySec >= 0
                ? retrySec === 0
                  ? 10
                  : Math.min(retrySec * 1000, 30_000)
                : status === 429
                  ? Math.min(
                      1200 * Math.pow(2, attempt) + Math.floor(Math.random() * 350),
                      20_000,
                    )
                  : 250 * (attempt + 1);
            if (status === 429 && retrySec !== 0) {
              throttledOrigins.add(url.origin);
              const state = getOriginState(url.origin);
              state.limit = 1;
              state.successStreak = 0;
              state.until = Math.max(state.until, performance.now() + waitMs);
            }
            throw Object.assign(new Error(`无法读取 ${label}（HTTP ${status}）`), {
              retryAfterMs: waitMs,
            });
          }
          const drainBodyless = () => {
            res.resume();
            return res.readableEnded
              ? undefined
              : new Promise<void>((ok) => {
                  res.once("end", ok);
                  res.once("close", ok);
                });
          };
          if (
            status === 304 &&
            (headers["If-None-Match"] || headers["If-Modified-Since"])
          ) {
            await drainBodyless();
            noteOriginSuccess(url.origin);
            return { resource: { stamp: previous! } };
          }
          if (method === "HEAD" && (status === 405 || status === 501)) {
            await drainBodyless();
            return { fallbackGet: true };
          }
          if (status !== 200)
            throw new Error(`无法读取 ${label}（HTTP ${status}）`);
          if (method === "HEAD") {
            await drainBodyless();
            noteOriginSuccess(url.origin);
            return {
              resource: {
                stamp: "",
                basePath: relativePath(scopeRoot, url),
              },
            };
          }
          if (Number(res.headers["content-length"]) > limit)
            throw new Error(`文档站资源过大：${label}`);
          const mime = res.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
          if (imageKind && !mime?.startsWith("image/")) throw new Error(`不是图片：${label}`);
          const bytes = await readDecodedBody(res, limit, label, signal);
          const validator = res.headers.etag
            ? ["etag", res.headers.etag]
            : res.headers["last-modified"]
              ? ["date", res.headers["last-modified"]]
              : ["hash", createHash("sha256").update(bytes).digest("hex")];
          const stamp = JSON.stringify([url.href, ...validator]);
          noteOriginSuccess(url.origin);
          return {
            resource: {
              bytes: previous === stamp ? undefined : bytes,
              stamp,
              ...(imageKind
                ? { imageExt: imageExtension(mime!, bytes), imageMime: mime! }
                : { basePath: relativePath(scopeRoot, url) }),
            },
          };
        } finally {
          releaseOriginTurn();
          // Let bodyless responses finish normally so the next request can reuse
          // this connection. Discard unread redirect/error bodies without pooling.
          if (method === "HEAD" || status === 304) res.resume();
          else if (!res.readableEnded) res.destroy();
        }
      };
      for (let attempt = 0; attempt < 6; attempt++) {
        importSignal?.throwIfAborted();
        const runAttempt = (): Promise<AttemptOutcome> => {
          if (method !== "GET" || attempt !== 0 || throttledOrigins.has(url.origin)) {
            const timeout = AbortSignal.timeout(30_000);
            return executeAttempt(
              importSignal ? AbortSignal.any([timeout, importSignal]) : timeout,
              attempt,
            );
          }
          const primaryCtrl = new AbortController();
          const hedgeCtrl = new AbortController();
          let settled = false;
          let hedgeStarted = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const sigFor = (ctrl: AbortController) => {
            const timeout = AbortSignal.timeout(30_000);
            return importSignal
              ? AbortSignal.any([timeout, ctrl.signal, importSignal])
              : AbortSignal.any([timeout, ctrl.signal]);
          };
          return new Promise<AttemptOutcome>((resolve, reject) => {
            const cleanup = () => {
              if (timer) clearTimeout(timer);
              importSignal?.removeEventListener("abort", onImportAbort);
            };
            const finish = (outcome: AttemptOutcome, winner: "primary" | "hedge") => {
              if (settled) return;
              settled = true;
              cleanup();
              if (winner === "primary") hedgeCtrl.abort();
              else primaryCtrl.abort();
              resolve(outcome);
            };
            let primaryErr: unknown;
            let primaryFailed = false;
            let hedgeFailed = false;
            const failIfDone = (err: unknown) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(err);
            };
            const onImportAbort = () => failIfDone(importSignal!.reason);
            importSignal?.addEventListener("abort", onImportAbort, { once: true });
            executeAttempt(sigFor(primaryCtrl), attempt).then(
              (outcome) => finish(outcome, "primary"),
              (err) => {
                primaryFailed = true;
                primaryErr = err;
                const isTimeout = err instanceof Error && err.name === "TimeoutError";
                if (!hedgeStarted || (!isTransientNetworkError(err) && !isTimeout) || hedgeFailed) {
                  hedgeCtrl.abort();
                  failIfDone(err);
                }
              },
            );
            // Race a single backup GET if the primary stream stalls past 8s on a slow proxy path.
            timer = setTimeout(() => {
              if (settled || importSignal?.aborted || throttledOrigins.has(url.origin)) return;
              hedgeStarted = true;
              executeAttempt(sigFor(hedgeCtrl), attempt).then(
                (outcome) => finish(outcome, "hedge"),
                (err) => {
                  hedgeFailed = true;
                  if (primaryFailed) failIfDone(primaryErr ?? err);
                },
              );
            }, 8_000);
          });
        };
        try {
          const outcome = await runAttempt();
          if ("fallbackGet" in outcome) {
            return request(scopeRoot, url, label, "GET", previous, kind, allowed);
          }
          if ("redirect" in outcome) {
            url = outcome.redirect;
            redirected = true;
            break;
          }
          return outcome.resource;
        } catch (error) {
          const retryAfterMs = (error as { retryAfterMs?: number })?.retryAfterMs;
          const retryable = retryAfterMs !== undefined;
          if (
            (!retryable && (!isTransientNetworkError(error) || attempt >= 2)) ||
            importSignal?.aborted ||
            attempt === 5
          )
            throw error;
          await delay(retryAfterMs ?? 150 * (attempt + 1), undefined, {
            signal: importSignal,
          });
        }
      }
      if (redirected) continue;
    }
    throw new Error("文档站重定向次数过多");
  }
  return { request, run };
}

function externalImageReader(
  root: URL,
  transport: ReturnType<typeof createHttpTransport>,
) {
  const allowed = (url: URL) =>
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    url.hostname !== root.hostname;
  return {
    resolve(src: string) {
      try {
        const url = new URL(src, root);
        url.hash = "";
        return allowed(url) ? url.href : null;
      } catch {
        return null;
      }
    },
    read: (url: string, stamp?: string) =>
      transport.run(() =>
        transport.request(root, new URL(url), url, "GET", stamp, "external-image", allowed),
      ),
  };
}

function bindHttpScope(
  root: URL,
  transport: ReturnType<typeof createHttpTransport>,
  rawEntry?: URL,
): SiteSource {
  const pageAllowed = (url: URL) => inScope(root, url);
  const originImageAllowed = (url: URL) =>
    url.origin === root.origin && !url.username && !url.password && safePath(url);
  const customEntry =
    rawEntry &&
    rawEntry.pathname !== root.pathname &&
    rawEntry.pathname !== `${root.pathname}index.html`;
  const readExactEntry = (target: URL) =>
    transport.run(() =>
      transport.request(
        root,
        target,
        relativePath(root, target) || "index.html",
        "GET",
        undefined,
        "entry",
        (url) =>
          originImageAllowed(url) &&
          (url.pathname === target.pathname ||
            url.pathname === root.pathname ||
            url.pathname === `${root.pathname}index.html`),
      ),
    0);
  const noSlash =
    root.pathname.length > 1
      ? new URL(root.href.slice(0, -1))
      : null;
  const entryRedirectAllowed = (url: URL) => {
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !safePath(url)
    )
      return false;
    if (root.protocol === "https:" && url.protocol !== "https:") return false;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && url.origin !== root.origin && !publicIP(host))
      return false;
    return true;
  };
  const defaultRead: SiteSource["read"] = (p, stamp) =>
    transport.run(() =>
      transport.request(root, new URL(encodePath(p), root), p, "GET", stamp, "page", pageAllowed),
    0);
  let self!: SiteSource;
  async function fetchEntryWithRedirect(target: URL): Promise<{
    source: SiteSource;
    resource: Resource;
  }> {
    if (self.read !== defaultRead) {
      const rel = relativePath(root, target);
      return { source: self, resource: await self.read(rel) };
    }
    if (!entryRedirectAllowed(target))
      throw new Error("请求超出文档站来源或路径范围");
    const res = await transport.run(
      () =>
        transport.request(
          root,
          target,
          relativePath(root, target) || "index.html",
          "GET",
          undefined,
          "entry",
          entryRedirectAllowed,
        ),
      0,
    );
    let finalHref = target.href;
    try {
      const parsed = JSON.parse(res.stamp);
      if (typeof parsed?.[0] === "string") finalHref = parsed[0];
    } catch {
      // ignore stamp parse failure
    }
    const finalUrl = new URL(finalHref);
    const nextRoot = new URL(finalUrl);
    nextRoot.hash = "";
    nextRoot.search = "";
    nextRoot.pathname = nextRoot.pathname
      .replace(/[^/]+\.html?$/i, "")
      .replace(/\/?$/, "/");
    if (nextRoot.href === root.href) return { source: self, resource: res };
    const nextSource = bindHttpScope(nextRoot, transport, finalUrl);
    return {
      source: nextSource,
      resource: {
        ...res,
        basePath: relativePath(nextRoot, finalUrl) || "index.html",
      },
    };
  }
  self = {
    root: root.href,
    rebase(pathname: string) {
      const next = new URL(pathname, root);
      next.hash = "";
      next.search = "";
      next.pathname = next.pathname
        .replace(/[^/]+\.html?$/i, "")
        .replace(/\/?$/, "/");
      if (next.origin !== root.origin || next.username || next.password || !safePath(next))
        throw new Error("请求超出文档站来源或路径范围");
      return bindHttpScope(next, transport);
    },
    async openEntry() {
      const candidates = customEntry
        ? [rawEntry!]
        : [
            new URL("index.html", root),
            root,
            ...(noSlash ? [noSlash] : []),
          ];
      let lastErr: unknown;
      for (const target of candidates) {
        try {
          return await fetchEntryWithRedirect(target);
        } catch (error) {
          lastErr = error;
          if (!notFound(error)) throw error;
        }
      }
      throw lastErr;
    },
    async followEntryRedirect(href: string, fromHref?: string) {
      const target = new URL(href, fromHref ? new URL(fromHref) : root);
      target.hash = "";
      return fetchEntryWithRedirect(target);
    },
    ...(customEntry ? { readEntry: () => readExactEntry(rawEntry) } : {}),
    ...(noSlash && !customEntry
      ? { readFallbackEntry: () => readExactEntry(noSlash) }
      : {}),
    resolve: (p, href) => resolveSiteRef(root, p, href),
    // A sitemap may live above the docs mount. Only request this fixed metadata
    // filename on the selected origin. Page and asset reads keep their own scope.
    async readSitemap(childUrl?: string) {
      if (childUrl) {
        const target = new URL(childUrl, root);
        if (
          target.origin !== root.origin ||
          target.username ||
          target.password ||
          !safePath(target) ||
          !/\.xml$/i.test(target.pathname)
        ) {
          throw new Error("请求超出文档站 sitemap 范围");
        }
        const resource = await transport.run(() =>
          transport.request(root, target, target.pathname, "GET", undefined, "sitemap", (u) => u.href === target.href),
        0);
        if (/^\s*(?:<!doctype html|<html)\b/i.test(resource.bytes!.toString("utf8", 0, 256))) {
          throw new Error(`无效的 sitemap XML：${target.pathname}`);
        }
        return resource;
      }
      const candidates: URL[] = [];
      for (let dir = root; ; dir = new URL("../", dir)) {
        candidates.push(new URL("sitemap.xml", dir));
        if (dir.pathname === "/") break;
      }
      const outcomes = await Promise.all(
        candidates.map(async (url) => {
          try {
            const resource = await transport.run(() =>
              transport.request(root, url, url.pathname, "GET", undefined, "sitemap", (u) => u.href === url.href),
            0);
            if (!/^\s*(?:<!doctype html|<html)\b/i.test(resource.bytes!.toString("utf8", 0, 256))) {
              return { resource };
            }
            return { miss: true as const };
          } catch (error) {
            return { error };
          }
        }),
      );
      for (const item of outcomes) {
        if ("resource" in item && item.resource) return item.resource;
        if ("error" in item && !notFound(item.error)) throw item.error;
      }
      throw new Error("找不到 Docusaurus sitemap.xml");
    },
    externalImages: externalImageReader(root, transport),
    originImages: {
      resolve(page: string, src: string) {
        try {
          const url = new URL(src, new URL(encodePath(page), root));
          if (!originImageAllowed(url) || inScope(root, url)) return null;
          url.hash = "";
          return url.href;
        } catch {
          return null;
        }
      },
      read: (url: string, stamp?: string) =>
        transport.run(() =>
          transport.request(root, new URL(url), url, "GET", stamp, "origin-image", originImageAllowed),
        ),
    },
    async exists(p: string) {
      try {
        await transport.run(() =>
          transport.request(root, new URL(encodePath(p), root), p, "HEAD", undefined, "page", pageAllowed),
        0);
        return true;
      } catch (e) {
        if (notFound(e)) return false;
        throw e;
      }
    },
    async probe(p: string) {
      try {
        const res = await transport.run(() =>
          transport.request(root, new URL(encodePath(p), root), p, "HEAD", undefined, "page", pageAllowed),
        0);
        return res.basePath || p;
      } catch (e) {
        if (notFound(e)) return null;
        throw e;
      }
    },
    read: defaultRead,
  };
  return self;
}

export function httpSiteSource(
  input: string,
  resolveProxy?: ProxyResolver,
  importSignal?: AbortSignal,
): SiteSource {
  const raw = new URL(input);
  if (
    !["http:", "https:"].includes(raw.protocol) ||
    raw.username ||
    raw.password ||
    !safePath(raw)
  )
    throw new Error("请输入 HTTP(S) 文档站地址");
  raw.hash = "";
  raw.search = "";
  const root = new URL(raw);
  root.pathname = root.pathname
    .replace(/[^/]+\.html?$/i, "")
    .replace(/\/?$/, "/");
  return bindHttpScope(root, createHttpTransport(resolveProxy, importSignal), raw);
}

export function createSiteAssetFetcher(
  resolveProxy?: ProxyResolver,
  importSignal?: AbortSignal,
) {
  const transport = createHttpTransport(resolveProxy, importSignal);
  return async (
    siteRoot: string,
    remoteUrl: string,
    kind: "site" | "origin" | "external",
    priority = 1,
  ): Promise<Resource> => {
    const root = new URL(siteRoot);
    const target = new URL(remoteUrl);
    if (kind === "site") {
      return transport.run(
        () =>
          transport.request(root, target, remoteUrl, "GET", undefined, "origin-image", (u) =>
            inScope(root, u),
          ),
        priority,
      );
    }
    if (kind === "origin") {
      return transport.run(
        () =>
          transport.request(root, target, remoteUrl, "GET", undefined, "origin-image", (u) =>
            u.origin === root.origin && !u.username && !u.password && safePath(u),
          ),
        priority,
      );
    }
    return transport.run(
      () =>
        transport.request(
          root,
          target,
          remoteUrl,
          "GET",
          undefined,
          "external-image",
          (u) =>
            u.protocol === "https:" &&
            !u.username &&
            !u.password &&
            !u.port &&
            u.hostname !== root.hostname,
        ),
      priority,
    );
  };
}
