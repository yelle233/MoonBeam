/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { SiteProfile } from "../plugins";
import { indexNavigation } from "./siteNavigation";
import { readSitemapUrls } from "./siteSitemap";
import { resolveSiteRef } from "./siteUrl";
import type {
  SitePlatform,
  SiteRenderFn,
  SiteResource,
  SiteSource,
} from "./platform";
import { SidebarMerge, type SidebarItem } from "./sidebarMerge";

const pageKey = (p: string) =>
  p.replace(/\/index\.html$/, "").replace(/\/$/, "") || "index.html";

const DEFAULT_REMOVE =
  "script, style, template, noscript, form, iframe, object, embed, svg, math, nav, aside";

function splitSelectors(selector: string) {
  const parts: string[] = [];
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[" || ch === "(") depth++;
    else if ((ch === "]" || ch === ")") && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      const part = selector.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const last = selector.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

export function selectProfileBody(doc: Document, selector: string) {
  for (const candidate of splitSelectors(selector)) {
    const el = doc.querySelector(candidate);
    if (el) return el;
  }
  return null;
}

export interface SiteAdapterResult {
  profile: {
    id: string;
    marker: string;
    body: string;
    remove: string;
    next: string;
    title?: string;
    callouts?: string;
  };
  mergeSidebar: boolean;
  scope: string | null;
  scopeOf: ((doc: Document) => string | null) | undefined;
  source: SiteSource;
  entry: SiteResource;
  entryPath: string;
  isExcluded: ((key: string) => boolean) | undefined;
  renderPage: SiteRenderFn | undefined;
  browserMode: "static" | "structure" | "auto" | "render";
  browserOpts: { readySelector?: string; settleMs?: number };
  pageUrl: ((base: string, href: string) => URL | null) | null;
  readPage: (key: string, previous?: string) => Promise<SiteResource>;
  resolve: SiteSource["resolve"];
  resolvePage: (base: string, href: string) => { relative: string; fragment: string } | null;
  paths: Set<string>;
  tree: ReturnType<typeof indexNavigation>;
  pageExists: (key: string) => Promise<boolean>;
  readSidebar?: (
    doc: Document,
    resolve: (href: string) => { relative: string; fragment: string } | null,
  ) => SidebarItem[];
  fallbackBody?: (doc: Document) => Element | null;
  checkPageScope?: (doc: Document, pagePath: string, hasPrior: boolean) => boolean;
  transformBody?: (body: Element, doc: Document) => void;
}

export async function matchPluginProfile(
  doc: Document,
  _source: SiteSource,
  profile: SiteProfile,
): Promise<boolean> {
  try {
    return Boolean(doc.querySelector(profile.marker));
  } catch {
    return false;
  }
}

// Adapters historically received Node's createHash; only sha256 is offered here.
function createHashHost(platform: Pick<SitePlatform, "sha256Hex" | "encodeUtf8">) {
  return (algorithm: string) => {
    if (algorithm.toLowerCase() !== "sha256") throw new Error(`不支持的哈希算法：${algorithm}`);
    const parts: Uint8Array[] = [];
    const hash = {
      update(data: string | Uint8Array) {
        parts.push(typeof data === "string" ? platform.encodeUtf8(data) : data);
        return hash;
      },
      digest(encoding?: string) {
        if (encoding !== "hex") throw new Error("仅支持 hex 摘要");
        const total = parts.reduce((n, part) => n + part.length, 0);
        const joined = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) { joined.set(part, offset); offset += part.length; }
        return platform.sha256Hex(joined);
      },
    };
    return hash;
  };
}

export async function readPluginSite(
  source: SiteSource,
  home: Document,
  homeResource: SiteResource,
  profile: SiteProfile,
  platform: Pick<SitePlatform, "parseHtml" | "parseXml" | "sha256Hex" | "decodeUtf8" | "encodeUtf8">,
  checkCancel?: () => void,
  renderPage?: SiteRenderFn,
): Promise<SiteAdapterResult> {
  if (!profile.adapterCode) {
    throw new Error(`文档站画像「${profile.id}」缺少适配器脚本（adapter）`);
  }
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const loader = new Function("module", "exports", "host", profile.adapterCode);
  loader(mod, mod.exports, {
    parseHTML: (html: string) => ({ document: platform.parseHtml(html) }),
    resolveSiteRef,
    readSitemapUrls: (src: SiteSource, cancel?: () => void, childUrl?: string, depth?: number) =>
      readSitemapUrls(src, platform, cancel, childUrl, depth),
    selectProfileBody,
    SidebarMerge,
    indexNavigation,
    pageKey,
    createHash: createHashHost(platform),
  });
  const exported = ((mod.exports as { default?: unknown }).default ?? mod.exports) as {
    readSite?: (ctx: {
      profile: SiteProfile;
      source: SiteSource;
      home: Document;
      homeResource: SiteResource;
      checkCancel?: () => void;
      renderPage?: SiteRenderFn;
    }) => Promise<Partial<SiteAdapterResult>>;
  };
  if (typeof exported?.readSite !== "function") {
    throw new Error(`文档站适配器「${profile.id}」未导出 readSite(ctx) 方法`);
  }
  const res = await exported.readSite({
    profile,
    source,
    home,
    homeResource,
    checkCancel,
    renderPage,
  });
  const effectiveSource = res.source ?? source;
  const remote = /^https?:\/\//i.test(effectiveSource.root);
  const paths = res.paths ?? new Set<string>();
  return {
    profile: {
      id: res.profile?.id ?? profile.id,
      marker: res.profile?.marker ?? profile.marker,
      body: res.profile?.body ?? profile.body,
      remove: res.profile?.remove ?? profile.remove ?? DEFAULT_REMOVE,
      next: res.profile?.next ?? profile.next ?? 'a[rel="next"]',
      title: res.profile?.title ?? profile.title,
      callouts: res.profile?.callouts ?? profile.callouts,
    },
    mergeSidebar: Boolean(res.mergeSidebar),
    scope: res.scope ?? null,
    scopeOf: res.scopeOf,
    source: effectiveSource,
    entry: res.entry ?? homeResource,
    entryPath: res.entryPath ?? "index.html",
    isExcluded: res.isExcluded,
    renderPage: res.renderPage !== undefined ? res.renderPage : remote ? renderPage : undefined,
    browserMode: res.browserMode ?? profile.browser?.mode ?? "auto",
    browserOpts: res.browserOpts ?? {
      readySelector: profile.browser?.readySelector ?? profile.body,
      settleMs: profile.browser?.settleMs,
    },
    pageUrl: res.pageUrl ?? null,
    readPage: res.readPage ?? ((key, previous) => effectiveSource.read(key, previous)),
    resolve: res.resolve ?? effectiveSource.resolve,
    resolvePage: res.resolvePage ?? effectiveSource.resolve,
    paths,
    tree:
      res.tree ??
      [...paths].map((p, key) => ({
        key,
        parent: null,
        title: null,
        path: p,
        fragment: "",
      })),
    pageExists: res.pageExists ?? ((key) => effectiveSource.exists(key)),
    readSidebar: res.readSidebar,
    fallbackBody: res.fallbackBody,
    checkPageScope: res.checkPageScope,
    transformBody: res.transformBody,
  };
}
