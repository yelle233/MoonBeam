import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";
import type { SiteProfile } from "../../shared/plugins";
import { indexNavigation } from "./siteNavigation";
import { readSitemapUrls } from "./siteSitemap";
import {
  resolveSiteRef,
  type Resource,
  type SiteRenderFn,
  type SiteSource,
} from "./siteSource";

const DEFAULT_REMOVE =
  "script, style, template, noscript, form, iframe, object, embed, svg, math";
const assetLikePath =
  /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|pdf|zip|tar|gz|css|js|json|xml|txt)$/i;
const pageKey = (p: string) =>
  p.replace(/\/index\.html$/, "").replace(/\/$/, "") || "index.html";
const missingFile = (e: unknown) =>
  ["ENOENT", "ENOTDIR", "EISDIR"].includes(
    (e as NodeJS.ErrnoException).code ?? "",
  );

export function pluginSiteScope(
  doc: Document,
  profile: SiteProfile,
): string | null {
  if (!profile.scope) return null;
  const parts: Array<string | null> = [];
  if (profile.scope.langAttr) {
    parts.push(doc.documentElement.getAttribute("lang")?.trim() ?? null);
  }
  for (const name of profile.scope.meta ?? []) {
    const val =
      doc
        .querySelector(`meta[name="${name}"]`)
        ?.getAttribute("content")
        ?.trim() ?? null;
    parts.push(val);
  }
  return parts.some(Boolean) ? JSON.stringify(parts) : null;
}

function stampUrl(stamp?: string) {
  if (!stamp) return null;
  try {
    const parsed = JSON.parse(stamp);
    return typeof parsed?.[0] === "string" ? parsed[0] : null;
  } catch {
    return null;
  }
}

async function readPluginRoute(
  src: SiteSource,
  remote: boolean,
  key: string,
  route: string,
  previous?: string,
) {
  if (remote) return src.read(route, previous);
  const files =
    key === "index.html" || key.endsWith(".html")
      ? [key]
      : [`${key}/index.html`, `${key}.html`];
  for (const file of files) {
    try {
      return { ...(await src.read(file, previous)), basePath: route };
    } catch (e) {
      if (!missingFile(e) || file === files.at(-1)) throw e;
    }
  }
  throw new Error(`找不到文档页：${key}`);
}

function isBrowserRendered(stamp?: string) {
  if (!stamp) return false;
  try {
    return JSON.parse(stamp)?.[1] === "browser";
  } catch {
    return false;
  }
}

export async function readPluginSite(
  source: SiteSource,
  home: Document,
  homeResource: Resource,
  profile: SiteProfile,
  checkCancel?: () => void,
  renderPage?: SiteRenderFn,
) {
  const remote = /^https?:\/\//i.test(source.root);
  const initialCanonical = home
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href");
  const baseUrl = new URL(
    remote ? source.root : (initialCanonical ?? "https://local.invalid/"),
  );

  let entryDoc = home;
  let entryResource = homeResource;
  const alreadyRendered = isBrowserRendered(homeResource.stamp);
  const browserMode = profile.browser?.mode ?? "static";
  const needsEntryRender =
    remote &&
    Boolean(renderPage) &&
    !alreadyRendered &&
    (browserMode === "render" ||
      ((browserMode === "structure" || browserMode === "auto") &&
        (!entryDoc.querySelector(profile.body) ||
          profile.enum.mode === "render-links")));

  if (needsEntryRender && renderPage) {
    checkCancel?.();
    const targetUrl = stampUrl(homeResource.stamp) ?? source.root;
    const rendered = await renderPage({
      url: targetUrl,
      scopeOrigin: baseUrl.origin,
      scopePrefix: profile.enum.pathPrefix,
      readySelector: profile.browser?.readySelector ?? profile.body,
      expandSelector: profile.browser?.expandSelector,
      settleMs: profile.browser?.settleMs,
    });
    const buf = Buffer.from(rendered.html, "utf8");
    entryDoc = parseHTML(rendered.html).document;
    entryResource = {
      bytes: buf,
      stamp: JSON.stringify([
        rendered.finalUrl,
        "browser",
        createHash("sha256").update(buf).digest("hex"),
      ]),
    };
  }

  const effectiveSource =
    remote &&
    source.rebase &&
    profile.enum.pathPrefix &&
    new URL(source.root).pathname !== profile.enum.pathPrefix
      ? source.rebase(profile.enum.pathPrefix)
      : source;
  const effectiveRoot = new URL(
    remote
      ? effectiveSource.root
      : (initialCanonical ?? "https://local.invalid/"),
  );
  effectiveRoot.pathname = effectiveRoot.pathname
    .replace(/\/index\.html$/, "/")
    .replace(/\/?$/, "/");

  function pageUrl(base: string, href: string) {
    try {
      const url = new URL(
        href,
        new URL(
          base.split("/").map(encodeURIComponent).join("/"),
          effectiveRoot,
        ),
      );
      return ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
        ? url
        : null;
    } catch {
      return null;
    }
  }

  const rawEntryUrl = remote
    ? (stampUrl(entryResource.stamp) ?? effectiveSource.root)
    : effectiveRoot.href;
  const entryTargetRef = resolveSiteRef(
    effectiveRoot,
    "index.html",
    rawEntryUrl,
  );
  const entryBasePath =
    entryTargetRef?.relative ?? entryResource.basePath ?? "index.html";
  const entryPath = pageKey(entryBasePath);
  entryResource = { ...entryResource, basePath: entryBasePath };

  const excludeList = (profile.enum.excludePrefixes ?? []).map((p) =>
    p.replace(/^\/+/, "").replace(/\/?$/, "/"),
  );
  const isExcluded = (key: string) =>
    excludeList.some(
      (prefix) => key === prefix.slice(0, -1) || key.startsWith(prefix),
    );

  const resolvePage = (base: string, href: string) => {
    const target = effectiveSource.resolve(base, href);
    return target && { ...target, relative: pageKey(target.relative) };
  };

  const routes = new Map<string, string>();
  const addRoute = (base: string, rawHref: string) => {
    const target = effectiveSource.resolve(base, rawHref);
    if (!target) return;
    const key = pageKey(target.relative);
    if (isExcluded(key) || assetLikePath.test(key)) return;
    const abs = pageUrl(base, rawHref);
    const keepRoute = abs?.pathname.endsWith("/")
      ? target.relative.replace(/index\.html$/, "")
      : target.relative;
    routes.set(key, keepRoute);
  };

  const collectFromDoc = (doc: Document, base: string) => {
    const sel = `${profile.tree ?? profile.sidebar ?? "nav, aside"} a[href], ${profile.next ?? 'a[rel="next"]'}`;
    for (const anchor of doc.querySelectorAll(sel)) {
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) continue;
      addRoute(base, href);
    }
  };

  if (profile.enum.mode === "sitemap") {
    try {
      for (const raw of await readSitemapUrls(effectiveSource, checkCancel)) {
        addRoute(entryBasePath, raw);
      }
    } catch (error) {
      const missingSitemap =
        missingFile(error) ||
        (error instanceof Error && /sitemap\.xml/.test(error.message));
      if (
        !missingSitemap ||
        !remote ||
        !renderPage ||
        browserMode === "static"
      ) {
        throw error;
      }
      collectFromDoc(entryDoc, entryBasePath);
    }
  } else if (profile.enum.mode === "search-json") {
    const res = await effectiveSource.read(profile.enum.path!);
    const parsed = JSON.parse(res.bytes!.toString("utf8")) as Record<
      string,
      unknown
    >;
    const items = parsed[profile.enum.itemsKey!];
    if (!Array.isArray(items)) {
      throw new Error(
        `插件索引 ${profile.enum.path} 缺少数组字段 ${profile.enum.itemsKey}`,
      );
    }
    for (const item of items) {
      const loc =
        item && typeof item === "object"
          ? (item as Record<string, unknown>)[profile.enum.locationKey!]
          : null;
      if (typeof loc === "string" && loc.trim()) {
        addRoute("index.html", loc.trim().split("#", 1)[0]);
      }
    }
  } else if (profile.enum.mode === "render-links") {
    if (!alreadyRendered && !needsEntryRender && remote && renderPage) {
      checkCancel?.();
      const targetUrl = stampUrl(entryResource.stamp) ?? effectiveSource.root;
      const rendered = await renderPage({
        url: targetUrl,
        scopeOrigin: effectiveRoot.origin,
        scopePrefix: effectiveRoot.pathname,
        readySelector: profile.browser?.readySelector ?? profile.body,
        expandSelector: profile.browser?.expandSelector,
        settleMs: profile.browser?.settleMs,
      });
      entryDoc = parseHTML(rendered.html).document;
    }
    collectFromDoc(entryDoc, entryBasePath);
  } else {
    collectFromDoc(entryDoc, entryBasePath);
  }

  routes.set(entryPath, entryBasePath);
  const paths = new Set([entryPath, ...routes.keys()]);
  const treeSelector = profile.tree ?? profile.sidebar ?? "nav li, aside li";
  const tree = indexNavigation(
    entryDoc,
    effectiveSource,
    entryBasePath,
    paths,
    treeSelector,
    entryPath,
    resolvePage,
  );
  const scope = pluginSiteScope(entryDoc, profile);
  const scopeOf = (doc: Document) => pluginSiteScope(doc, profile);

  async function readPage(key: string, previous?: string): Promise<Resource> {
    const route = routes.get(key) ?? key;
    if (remote && renderPage && browserMode === "render") {
      const url = pageUrl(route, "");
      if (!url) throw new Error(`无效页面地址：${key}`);
      const rendered = await renderPage({
        url: url.href,
        scopeOrigin: effectiveRoot.origin,
        scopePrefix: effectiveRoot.pathname,
        readySelector: profile.browser?.readySelector ?? profile.body,
        settleMs: profile.browser?.settleMs,
      });
      const buf = Buffer.from(rendered.html, "utf8");
      const stamp = JSON.stringify([
        rendered.finalUrl,
        "browser",
        createHash("sha256").update(buf).digest("hex"),
      ]);
      return {
        bytes: previous === stamp ? undefined : buf,
        stamp,
        basePath: route,
      };
    }
    return readPluginRoute(effectiveSource, remote, key, route, previous);
  }

  return {
    profile: {
      id: profile.id,
      marker: profile.marker,
      body: profile.body,
      remove: profile.remove ?? DEFAULT_REMOVE,
      next: profile.next ?? 'a[rel="next"]',
      title: profile.title,
    },
    scope,
    scopeOf,
    source: effectiveSource,
    entry: entryResource,
    entryPath,
    isExcluded,
    renderPage: remote ? renderPage : undefined,
    browserMode,
    browserOpts: {
      readySelector: profile.browser?.readySelector ?? profile.body,
      settleMs: profile.browser?.settleMs,
    },
    pageUrl: remote ? pageUrl : null,
    readPage,
    resolve: effectiveSource.resolve,
    resolvePage,
    paths,
    tree,
    async pageExists(key: string) {
      if (remote) return effectiveSource.exists(routes.get(key) ?? key);
      try {
        await readPage(key);
        return true;
      } catch (e) {
        if (missingFile(e)) return false;
        throw e;
      }
    },
  };
}
