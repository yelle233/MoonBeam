import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";
import type { SiteProfile, SiteProfileEnum } from "../../shared/plugins";
import { DocusaurusNavigation, type SidebarItem } from "./docusaurusNavigation";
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

function getEnumStrategies(profile: SiteProfile): SiteProfileEnum[] {
  return Array.isArray(profile.enum) ? profile.enum : [profile.enum];
}

export async function matchPluginProfile(
  doc: Document,
  source: SiteSource,
  profile: SiteProfile,
): Promise<boolean> {
  try {
    if (!doc.querySelector(profile.marker)) return false;
    for (const sel of profile.detect?.all ?? []) {
      if (!doc.querySelector(sel)) return false;
    }
    for (const file of profile.detect?.fileExists ?? []) {
      if (!(await source.exists(file))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function readPluginSidebar(
  doc: Document,
  selector: string,
  resolve: (href: string) => { relative: string; fragment: string } | null,
): SidebarItem[] {
  const items = Array.from(doc.querySelectorAll(selector));
  if (!items.length) return [];
  const itemSet = new Set(items);
  const byEl = new Map<Element, SidebarItem>();
  const roots: SidebarItem[] = [];

  for (const el of items) {
    let parentEl: Element | null = el.parentElement;
    while (parentEl && !itemSet.has(parentEl)) parentEl = parentEl.parentElement;

    const anchor = Array.from(el.querySelectorAll("a[href]")).find((a) => {
      let cur: Element | null = a.parentElement;
      while (cur && cur !== el) {
        if (itemSet.has(cur)) return false;
        cur = cur.parentElement;
      }
      return true;
    });

    const href = anchor?.getAttribute("href")?.trim();
    const ref = href && href !== "#" ? resolve(href) : null;
    const rawTitle =
      anchor?.textContent ??
      Array.from(el.childNodes)
        .filter((n) => {
          const name = n.nodeName.toUpperCase();
          if (name === "UL" || name === "OL") return false;
          if (n.nodeType === 1) {
            const childEl = n as Element;
            if (
              itemSet.has(childEl) ||
              items.some((other) => other !== el && childEl.contains(other))
            )
              return false;
          }
          return true;
        })
        .map((n) => n.textContent)
        .join(" ");
    const title = rawTitle.replace(/\s+/g, " ").trim();
    if (!title) continue;

    const hasChildItems = items.some((other) => other !== el && el.contains(other));
    if (!ref && !hasChildItems) continue;

    const node: SidebarItem = { title };
    if (ref) {
      node.path = ref.relative;
      if (ref.fragment) node.fragment = ref.fragment;
    }
    if (hasChildItems) node.children = [];

    if (parentEl && byEl.has(parentEl)) {
      const parentNode = byEl.get(parentEl)!;
      parentNode.children ??= [];
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
    byEl.set(el, node);
  }
  return roots;
}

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

function readDotPath(obj: unknown, dotPath: string): unknown {
  let cur: unknown = obj;
  for (const part of dotPath.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function unwrapJsonPayload(raw: string, stripPrefix?: string, stripSuffix?: string): string {
  let text = raw.trim();
  if (stripPrefix) {
    const idx = text.indexOf(stripPrefix);
    if (idx >= 0) text = text.slice(idx + stripPrefix.length).trimStart();
  }
  if (stripSuffix) {
    const idx = text.lastIndexOf(stripSuffix);
    if (idx >= 0) text = text.slice(0, idx).trimEnd();
  }
  return text;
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
  const strategies = getEnumStrategies(profile);
  const primaryPrefix = strategies.find((s) => s.pathPrefix)?.pathPrefix;
  const initialCanonical = home
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href");
  const baseUrl = new URL(
    remote ? source.root : (initialCanonical ?? "https://local.invalid/"),
  );

  let entryDoc = home;
  let entryResource = homeResource;

  // Follow landing-page CTA into the actual docs entry when the landing page lacks a doc body or sidebar tree.
  const hasDocBody = (doc: Document) =>
    Boolean(doc.querySelector(profile.body)?.textContent?.trim());
  const hasDocTree = (doc: Document) =>
    !profile.tree || Boolean(doc.querySelector(profile.tree));
  if (
    profile.landingLinkSelector &&
    (!hasDocBody(entryDoc) || !hasDocTree(entryDoc))
  ) {
    const landingBase = entryResource.basePath ?? "index.html";
    const seenLanding = new Set<string>([pageKey(landingBase)]);
    let bodyOnlyFallback: { doc: Document; res: Resource } | null = null;
    let tried = 0;
    for (const a of Array.from(entryDoc.querySelectorAll(profile.landingLinkSelector))) {
      if (tried >= 8) break;
      const href = a.getAttribute("href")?.trim();
      if (!href || href.startsWith("#")) continue;
      const target = source.resolve(landingBase, href);
      if (!target) continue;
      const key = pageKey(target.relative);
      if (seenLanding.has(key) || assetLikePath.test(key)) continue;
      seenLanding.add(key);
      tried++;
      try {
        checkCancel?.();
        const nextRes = await readPluginRoute(source, remote, key, target.relative);
        if (nextRes.bytes) {
          const nextDoc = parseHTML(nextRes.bytes.toString("utf8")).document;
          if (hasDocBody(nextDoc)) {
            if (hasDocTree(nextDoc)) {
              entryDoc = nextDoc;
              entryResource = nextRes;
              bodyOnlyFallback = null;
              break;
            }
            if (!bodyOnlyFallback && !hasDocBody(entryDoc)) {
              bodyOnlyFallback = { doc: nextDoc, res: nextRes };
            }
          }
        }
      } catch {
        checkCancel?.();
      }
    }
    if (bodyOnlyFallback) {
      entryDoc = bodyOnlyFallback.doc;
      entryResource = bodyOnlyFallback.res;
    }
  }

  const alreadyRendered = isBrowserRendered(entryResource.stamp);
  const browserMode = profile.browser?.mode ?? "static";
  const hasRenderLinks = strategies.some((s) => s.mode === "render-links");
  const needsEntryRender =
    remote &&
    Boolean(renderPage) &&
    !alreadyRendered &&
    (browserMode === "render" ||
      ((browserMode === "structure" || browserMode === "auto") &&
        (!entryDoc.querySelector(profile.body)?.textContent?.trim() || hasRenderLinks)));

  if (needsEntryRender && renderPage) {
    checkCancel?.();
    const targetUrl = stampUrl(entryResource.stamp) ?? source.root;
    const rendered = await renderPage({
      url: targetUrl,
      scopeOrigin: baseUrl.origin,
      scopePrefix: primaryPrefix,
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
    primaryPrefix &&
    new URL(source.root).pathname !== primaryPrefix
      ? source.rebase(primaryPrefix)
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

  const entryTargetRef = remote
    ? resolveSiteRef(
        effectiveRoot,
        "index.html",
        stampUrl(entryResource.stamp) ?? effectiveSource.root,
      )
    : null;
  const entryBasePath =
    entryTargetRef?.relative ?? entryResource.basePath ?? "index.html";
  const entryPath = pageKey(entryBasePath);
  entryResource = { ...entryResource, basePath: entryBasePath };

  const excludeSet = new Set<string>();
  for (const strat of strategies) {
    for (const p of strat.excludePrefixes ?? []) {
      excludeSet.add(p.replace(/^\/+/, "").replace(/\/?$/, "/"));
    }
  }
  // Exclude alternate version/language path prefixes advertised in switcher links.
  if (profile.scope?.switcherSelector) {
    const entryDir = entryPath.includes("/") ? `${entryPath.slice(0, entryPath.lastIndexOf("/") + 1)}` : "";
    for (const a of Array.from(entryDoc.querySelectorAll(profile.scope.switcherSelector))) {
      const href = a.getAttribute("href")?.trim();
      if (!href || href.startsWith("#")) continue;
      const target = effectiveSource.resolve(entryBasePath, href);
      if (!target) continue;
      const altKey = pageKey(target.relative);
      if (altKey === entryPath || altKey === "index.html") continue;
      const altPrefix = altKey.includes("/") ? `${altKey.split("/", 1)[0]}/` : `${altKey}/`;
      if (altPrefix && (!entryDir || !entryDir.startsWith(altPrefix))) {
        excludeSet.add(altPrefix);
      }
    }
  }
  const excludeList = [...excludeSet];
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

  let lastEnumError: unknown = null;
  for (let i = 0; i < strategies.length; i++) {
    const strat = strategies[i];
    const hasMore = i < strategies.length - 1;
    const beforeCount = routes.size;
    try {
      if (strat.mode === "sitemap") {
        try {
          for (const raw of await readSitemapUrls(effectiveSource, checkCancel)) {
            addRoute(entryBasePath, raw);
          }
        } catch (error) {
          const missingSitemap =
            missingFile(error) ||
            (error instanceof Error && /sitemap\.xml/.test(error.message));
          if (hasMore && missingSitemap) {
            lastEnumError = error;
            continue;
          }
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
      } else if (strat.mode === "search-json") {
        const res = await effectiveSource.read(strat.path!);
        const unwrapped = unwrapJsonPayload(
          res.bytes!.toString("utf8"),
          strat.stripPrefix,
          strat.stripSuffix,
        );
        const parsed = JSON.parse(unwrapped) as unknown;
        const items = readDotPath(parsed, strat.itemsKey!);
        if (!Array.isArray(items)) {
          throw new Error(
            `插件索引 ${strat.path} 缺少数组字段 ${strat.itemsKey}`,
          );
        }
        for (const item of items) {
          const loc =
            item && typeof item === "object"
              ? readDotPath(item, strat.locationKey!)
              : null;
          if (typeof loc === "string" && loc.trim()) {
            addRoute("index.html", loc.trim().split("#", 1)[0]);
          }
        }
      } else if (strat.mode === "render-links") {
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
      if (routes.size > beforeCount) break;
    } catch (err) {
      lastEnumError = err;
      if (!hasMore) throw err;
    }
  }
  if (routes.size === 0 && lastEnumError && strategies.length > 1) {
    // Only fail if every fallback strategy failed and no routes were collected at all.
    if (!entryDoc.querySelector(profile.body)) throw lastEnumError;
  }

  routes.set(entryPath, entryBasePath);
  const paths = new Set([entryPath, ...routes.keys()]);
  const treeSelector = profile.tree ?? profile.sidebar ?? "nav li, aside li";
  let tree = indexNavigation(
    entryDoc,
    effectiveSource,
    entryBasePath,
    paths,
    treeSelector,
    entryPath,
    resolvePage,
  );
  if (profile.mergeSidebar) {
    const initialSidebar = readPluginSidebar(entryDoc, treeSelector, (href) =>
      resolvePage(entryBasePath, href),
    );
    if (initialSidebar.length) {
      const nav = new DocusaurusNavigation();
      const entryTitle =
        entryDoc.querySelector("h1")?.textContent?.trim() || entryPath;
      for (const p of paths) {
        nav.add(p, p === entryPath ? entryTitle : p, p === entryPath ? initialSidebar : []);
      }
      tree = nav.entries();
    }
  }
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
      callouts: profile.callouts,
    },
    mergeSidebar: Boolean(profile.mergeSidebar),
    sidebarSelector: treeSelector,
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
