import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { createSiteConnection, type ProxyResolver } from "./siteConnection";
import { downloadSlots, limitActive, waitWithSignal } from "./importConcurrency";
import { imageExtension } from "./siteImage";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

interface Resource {
  stamp: string;
  bytes?: Buffer;
  basePath?: string;
  imageExt?: string;
}
export interface SiteSource {
  root: string;
  externalImages: {
    resolve(src: string): string | null;
    read(url: string, previous?: string): Promise<Resource>;
  };
  resolve(
    page: string,
    href: string,
  ): { relative: string; fragment: string } | null;
  exists(relative: string): Promise<boolean>;
  read(relative: string, previous?: string): Promise<Resource>;
}

const localBase = new URL("https://local.invalid/");
const encodePath = (p: string) =>
  p.split("/").map(encodeURIComponent).join("/");
function safePath(url: URL) {
  // Encoded separators (including double encoding) are interpreted differently by static servers.
  return (
    !/%(?:2f|5c|25|00)/i.test(url.pathname) &&
    !/[\\\x00-\x1f]/.test(decodeURIComponent(url.pathname))
  );
}
function inScope(root: URL, url: URL) {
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
function resolve(root: URL, page: string, href: string) {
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
  return {
    root,
    externalImages: httpTransport(localBase, resolveProxy).externalImages,
    resolve: (p, href) => resolve(localBase, p, href),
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
}

const maxBytes = 32 * 1024 * 1024;
export function httpSiteSource(
  input: string,
  resolveProxy?: ProxyResolver,
  importSignal?: AbortSignal,
): SiteSource {
  const root = new URL(input);
  if (
    !["http:", "https:"].includes(root.protocol) ||
    root.username ||
    root.password ||
    !safePath(root)
  )
    throw new Error("请输入 HTTP(S) 文档站地址");
  root.hash = "";
  root.search = "";
  root.pathname = root.pathname
    .replace(/[^/]+\.html?$/i, "")
    .replace(/\/?$/, "/");
  return { root: root.href, resolve: (p, href) => resolve(root, p, href), ...httpTransport(root, resolveProxy, importSignal) };
}

function httpTransport(root: URL, resolveProxy?: ProxyResolver, importSignal?: AbortSignal) {
  const connections = new Map<string, ReturnType<typeof createSiteConnection>>();
  const externalAllowed = (url: URL) => url.protocol === "https:" && !url.username && !url.password &&
    !url.port && url.hostname !== root.hostname;
  const run = limitActive(downloadSlots);
  let nextRequest = 0, nextBytes = 0;
  async function request(
    relative: string,
    method: "HEAD" | "GET",
    previous?: string,
    externalImage = false,
  ): Promise<Resource> {
    let url = externalImage ? new URL(relative) : new URL(encodePath(relative), root);
    const limit = externalImage ? 8 * 1024 * 1024 : maxBytes;
    const notModified = previous
      ? (JSON.parse(previous) as [string, string, string])
      : null;
    for (let hop = 0; hop <= 5; hop++) {
      if (!(externalImage ? externalAllowed(url) : inScope(root, url))) throw new Error("请求超出文档站来源或路径范围");
      const headers: Record<string, string> = { "Accept-Encoding": "identity" };
      if (notModified?.[0] === url.href) {
        if (notModified[1] === "etag")
          headers["If-None-Match"] = notModified[2];
        if (notModified[1] === "date")
          headers["If-Modified-Since"] = notModified[2];
      }
      importSignal?.throwIfAborted();
      const timeout = AbortSignal.timeout(30_000);
      const signal = importSignal ? AbortSignal.any([timeout, importSignal]) : timeout;
      let connection = connections.get(url.origin);
      if (!connection) {
        connection = createSiteConnection(url, resolveProxy, !externalImage);
        connections.set(url.origin, connection);
      }
      const options = await waitWithSignal(connection(url, signal), signal);
      // Reserve starts across all hosts, including redirects, after proxy resolution.
      const now = performance.now(), start = Math.max(now, nextRequest);
      nextRequest = start + 100;
      if (start > now) await delay(start - now, undefined, { signal });
      const res = await new Promise<http.IncomingMessage>((ok, fail) => {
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
      const status = res.statusCode;
      try {
        if (
          status &&
          [301, 302, 303, 307, 308].includes(status) &&
          res.headers.location
        ) {
          url = new URL(res.headers.location, url);
          continue;
        }
        if (status === 404 || status === 410)
          throw Object.assign(new Error(`找不到文档站资源：${relative}`), {
            code: "ENOENT",
          });
        if (
          status === 304 &&
          (headers["If-None-Match"] || headers["If-Modified-Since"])
        )
          return { stamp: previous! };
        if (method === "HEAD" && (status === 405 || status === 501))
          return request(relative, "GET");
        if (status !== 200)
          throw new Error(`无法读取 ${relative}（HTTP ${status}）`);
        if (method === "HEAD") return { stamp: "" };
        if (Number(res.headers["content-length"]) > limit)
          throw new Error(`文档站资源过大：${relative}`);
        const mime = res.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
        if (externalImage && !mime?.startsWith("image/")) throw new Error(`不是图片：${relative}`);
        const parts: Buffer[] = [];
        let total = 0;
        for await (const chunk of res) {
          total += chunk.length;
          if (total > limit) throw new Error(`文档站资源过大：${relative}`);
          parts.push(chunk);
          const now = performance.now();
          nextBytes = Math.max(nextBytes, now) + (chunk.length / (8 * 1024 * 1024)) * 1000;
          const wait = nextBytes - now;
          if (wait >= 30) await delay(wait, undefined, { signal });
        }
        const bytes = Buffer.concat(parts);
        const validator = res.headers.etag
          ? ["etag", res.headers.etag]
          : res.headers["last-modified"]
            ? ["date", res.headers["last-modified"]]
            : ["hash", createHash("sha256").update(bytes).digest("hex")];
        const stamp = JSON.stringify([url.href, ...validator]);
        return {
          bytes: previous === stamp ? undefined : bytes,
          stamp,
          ...(externalImage ? { imageExt: imageExtension(mime!, bytes) } : { basePath: relativePath(root, url) }),
        };
      } finally {
        // Let bodyless responses finish normally so the next request can reuse
        // this connection. Discard unread redirect/error bodies without pooling.
        if (method === "HEAD" || status === 304) res.resume();
        else if (!res.readableEnded) res.destroy();
      }
    }
    throw new Error("文档站重定向次数过多");
  }
  return {
    externalImages: {
      resolve(src: string) {
        try {
          const url = new URL(src, root);
          url.hash = "";
          return externalAllowed(url) ? url.href : null;
        } catch { return null; }
      },
      read: (url: string, stamp?: string) => run(() => request(url, "GET", stamp, true)),
    },
    async exists(p: string) {
      try {
        await run(() => request(p, "HEAD"));
        return true;
      } catch (e) {
        if (notFound(e)) return false;
        throw e;
      }
    },
    read: (p: string, stamp?: string) => run(() => request(p, "GET", stamp)),
  };
}
