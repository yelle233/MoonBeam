/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { groupFlowBlocks } from "../flowChunks";
import type { DocSite, SiteImportActivity } from "../types";
import type { SiteProfile, SiteProfileBrowserMode } from "../plugins";
import sphinx from "./sphinx.json";
import { SidebarMerge } from "./sidebarMerge";
import { SphinxNavigation, extractSphinxPageNav } from "./sphinxNavigation";
import { matchPluginProfile, readPluginSite, selectProfileBody } from "./pluginSite";
import { imageExtension } from "./siteImage";
import { encodePath, inScope, scopedPageId } from "./siteUrl";
import { inOrder, orderLookahead } from "./importConcurrency";
import { indexNavigation, pageNavigation } from "./siteNavigation";
import type { PageChange, PageInputs } from "./snapshot";
import {
  pathExtname,
  type LazyAssetEntry,
  type SitePlatform,
  type SiteRenderFn,
  type SiteResource,
  type SiteSource,
  type SiteStageHandle,
  type SiteStore,
} from "./platform";

type ReportActivity = (activity: SiteImportActivity) => void;
type InlineImage = { bytes: Uint8Array; ext: string } | Error;

export interface DocSiteImportOptions {
  progress?: (site: DocSite) => void;
  activity?: ReportActivity;
  signal?: AbortSignal;
  profiles?: SiteProfile[];
  renderPage?: SiteRenderFn;
  lazyAssets?: boolean;
}

export interface DocSiteResyncOptions {
  signal?: AbortSignal;
  checkCancel?: () => void;
  onPrepared?: (page: string) => void;
  profiles?: SiteProfile[];
  renderPage?: SiteRenderFn;
  lazyAssets?: boolean;
}

const ALLOWED_READER_CLASSES = new Set([
  "mb-card", "mb-only-light", "mb-only-dark", "mb-callout", "mb-callout-title",
  "mb-callout-danger", "mb-callout-warning", "mb-callout-tip", "mb-callout-important", "mb-callout-info",
]);
const ALLOWED_TAGS = new Set(
  "a abbr b blockquote br caption cite code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre samp section small span strong sub summary sup table tbody td th thead tr ul var wbr".split(" "),
);
const CARD_EL_RE = /(?:^|[\s_-])(?:doc-card|card|tile)(?:$|[\s_-])/i;
const CARD_BOX_RE = /(?:^|[\s_-])(?:doc-card-grid|cards)(?:$|[\s_-])/i;
const BLOCK_SKIP_RE = /^(?:h[1-6]|p|div|ul|ol|pre|blockquote|table|hr|section|figure|dl)$/i;
const ASSET_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;
const errorCode = (e: unknown) => (e as { code?: string } | null | undefined)?.code;
const skippableError = (e: unknown) =>
  ["ENOENT", "ENOTDIR", "EISDIR", "ERR_OUT_OF_SCOPE"].includes(errorCode(e) ?? "");

// Sphinx writes JSON (or in Sphinx < 5, a JS object literal with unquoted keys) inside Search.setIndex(...).
function getDocnames(source: string): string[] {
  const payload = /^\s*Search\.setIndex\s*\(([\s\S]*)\)\s*;?\s*$/.exec(source)?.[1];
  let docnames: unknown = null;
  if (payload) {
    try { docnames = JSON.parse(payload)?.docnames; } catch {
      const m = /(?:^|[{,\s])(?:"docnames"|'docnames'|docnames)\s*:\s*(\[(?:\s*"(?:\\.|[^"\\])*"\s*(?:,\s*"(?:\\.|[^"\\])*"\s*)*)?\])/.exec(payload);
      if (m) try { docnames = JSON.parse(m[1]); } catch { docnames = null; }
    }
  }
  if (!Array.isArray(docnames) || !docnames.every((n: unknown) =>
    typeof n === "string" && !n.includes("\\") && !n.includes(":") && n.split("/").every((p) => p && p !== "." && p !== "..")
  )) throw new Error("不支持此 Sphinx 搜索索引格式");
  return docnames;
}

function isBotChallengePage(doc: Document): boolean {
  if (doc.querySelector('link[href*="/.within.website/"], script[src*="/.within.website/"], script[src*="/cdn-cgi/challenge-platform"]')) return true;
  return /^(?:making sure you(?:'|’)?re not a bot!?|just a moment\.{0,3}|attention required!?)$/i.test(doc.querySelector("title")?.textContent?.trim() ?? "");
}

function normalizeSphinxBody(body: Element, doc: Document) {
  for (const img of Array.from(body.querySelectorAll("img"))) {
    const cls = img.getAttribute("class") ?? "";
    if (/iconHover|hover[-_]?icon|--hover/i.test(cls) && (img.parentElement?.querySelectorAll("img").length ?? 0) > 1) {
      img.remove();
      continue;
    }
    if (/\bonly-light\b/i.test(cls)) img.classList.add("mb-only-light");
    else if (/\bonly-dark\b/i.test(cls)) img.classList.add("mb-only-dark");
  }
  const cardLinks = new Set<Element>(), cards = new Set<Element>();
  const hasCardAncestor = (el: Element) => {
    for (let p = el.parentElement; p && p !== body; p = p.parentElement) if (cards.has(p)) return true;
    return false;
  };
  for (const el of Array.from(body.querySelectorAll("*"))) {
    if (el.closest("pre, code, table")) continue;
    const cls = el.getAttribute("class") ?? "", pCls = el.parentElement?.getAttribute("class") ?? "";
    if (el.localName === "a" && !hasCardAncestor(el) && (CARD_EL_RE.test(cls) || CARD_BOX_RE.test(pCls) || Boolean(el.querySelector("h1,h2,h3,h4,h5,h6,p,div")))) {
      cardLinks.add(el);
      cards.add(el);
    } else if (CARD_EL_RE.test(cls) && !CARD_BOX_RE.test(cls)) {
      cards.add(el);
    }
  }
  for (const card of cards) {
    const nodes = Array.from(card.childNodes);
    for (let i = 0; i < nodes.length - 1; i++) {
      if (nodes[i].nodeType !== 1 || nodes[i + 1].nodeType !== 1) continue;
      const prevEl = nodes[i] as Element, nextEl = nodes[i + 1] as Element;
      if (BLOCK_SKIP_RE.test(prevEl.localName) || BLOCK_SKIP_RE.test(nextEl.localName) ||
        ["br", "img", "small", "sub", "sup"].includes(nextEl.localName.toLowerCase()) ||
        ["br", "img"].includes(prevEl.localName.toLowerCase())) continue;
      const nextText = (nextEl.textContent ?? "").trimStart();
      if (!nextText || /^[,.;:!?)\]}]/.test(nextText)) continue;
      card.insertBefore(doc.createTextNode((prevEl.localName === "strong" || prevEl.localName === "b") && nextEl.localName === "span" ? " — " : " "), nextEl);
    }
    if (!card.querySelector("h1,h2,h3,h4,h5,h6,p,div,ul,ol,pre,blockquote,table") &&
      !card.parentElement?.closest("p,li,td,th,dt,dd,h1,h2,h3,h4,h5,h6,a") &&
      (card.textContent ?? "").trim()) {
      const p = doc.createElement("p");
      if (card.localName === "div") { p.append(...Array.from(card.childNodes)); card.replaceWith(p); }
      else if (card.localName === "a") { card.parentNode?.insertBefore(p, card); p.appendChild(card); }
    }
  }
  for (const link of cardLinks) link.classList.add("mb-card");
}

function decodeDataImage(src: string, platform: SitePlatform): { key: string; value: InlineImage } | null {
  if (!/^data:image\//i.test(src)) return null;
  const bad = (msg: string) => ({ key: `data-bad:${platform.sha256Hex(src)}`, value: new Error(msg) });
  const m = /^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9_.+-]+=[^;,]+)*)(;base64)?,([\s\S]*)$/i.exec(src);
  if (!m) return bad("内联图片格式无效");
  if (m[4].length > 12 * 1024 * 1024) return bad("内联图片过大");
  let bytes: Uint8Array;
  try {
    bytes = m[3] ? platform.decodeBase64(m[4].replace(/\s+/g, "")) : platform.encodeUtf8(decodeURIComponent(m[4]));
  } catch { return bad("内联图片解码失败"); }
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return bad("内联图片大小超出限制");
  try {
    return { key: `data:${platform.sha256Hex(bytes)}`, value: { bytes, ext: imageExtension(m[1].toLowerCase(), bytes) } };
  } catch (cause) {
    return { key: `data-bad:${platform.sha256Hex(src)}`, value: cause instanceof Error ? cause : new Error(String(cause)) };
  }
}

function metaRefreshHref(doc: Document): string | null {
  for (const meta of doc.querySelectorAll("meta[http-equiv]")) {
    if (meta.getAttribute("http-equiv")?.trim().toLowerCase() !== "refresh") continue;
    const m = /^\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*(.+?)\s*$/i.exec(meta.getAttribute("content") ?? "");
    if (!m || Number(m[1]) > 5) continue;
    const target = m[2].replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
    if (target) return target;
  }
  return null;
}

const firstSrcsetUrl = (raw: string | null) =>
  raw?.split(",").map((p) => p.trim().split(/\s+/, 1)[0]).find(Boolean) ?? null;

function entryStampUrl(stamp?: string): string | null {
  if (!stamp) return null;
  try { const parsed = JSON.parse(stamp); return typeof parsed?.[0] === "string" ? parsed[0] : null; } catch { return null; }
}

async function openInitialResource(source: SiteSource): Promise<{ source: SiteSource; resource: SiteResource }> {
  if (source.openEntry) return source.openEntry();
  if (source.readEntry) {
    try { return { source, resource: await source.readEntry() }; }
    catch (e) { if (errorCode(e) !== "ENOENT") throw e; }
  }
  try { return { source, resource: await source.read("index.html") }; }
  catch (e) { if (errorCode(e) !== "ENOENT") throw e; }
  try { return { source, resource: await source.read("") }; }
  catch (e) {
    if (errorCode(e) === "ENOENT" && source.readFallbackEntry) {
      return { source, resource: await source.readFallbackEntry() };
    }
    throw e;
  }
}

async function readInitialEntry(source: SiteSource, platform: SitePlatform) {
  let current = await openInitialResource(source);
  const seen = new Set<string>();
  for (let hop = 0; hop < 3 && current.resource.bytes; hop++) {
    const target = metaRefreshHref(platform.parseHtml(platform.decodeUtf8(current.resource.bytes)));
    if (!target) break;
    if (current.source.followEntryRedirect) {
      const fromUrl = entryStampUrl(current.resource.stamp) ?? current.source.root;
      seen.add(fromUrl);
      let abs: URL;
      try { abs = new URL(target, fromUrl); abs.hash = ""; } catch { break; }
      if (seen.has(abs.href)) break;
      current = await current.source.followEntryRedirect(target, fromUrl);
    } else {
      const base = current.resource.basePath ?? "index.html";
      seen.add(base);
      const ref = current.source.resolve(base, target);
      if (!ref || seen.has(ref.relative)) break;
      current = { source: current.source, resource: await current.source.read(ref.relative) };
    }
  }
  return current;
}

async function readSite(
  source: SiteSource,
  platform: SitePlatform,
  checkCancel?: () => void,
  activity?: ReportActivity,
  width = 1,
  options?: { profiles?: SiteProfile[]; renderPage?: SiteRenderFn; expectedProfileId?: string },
) {
  activity?.({ phase: "home" });
  const { source: entrySource, resource: initialEntry } = await readInitialEntry(source, platform);
  let activeEntry = initialEntry;
  let index = platform.parseHtml(platform.decodeUtf8(activeEntry.bytes!));
  const rawTitle = index.querySelector("title")?.textContent?.trim();
  const siteTitleFor = (doc: Document) => rawTitle || doc.querySelector("title")?.textContent?.trim() || entrySource.root;
  activity?.({ phase: "index" });

  const isSphinxDoc = (doc: Document) => Boolean(doc.querySelector(sphinx.marker) && selectProfileBody(doc, sphinx.body));
  const matchPlugin = async (doc: Document) => {
    for (const p of options?.profiles ?? []) if (await matchPluginProfile(doc, entrySource, p)) return p;
    return undefined;
  };

  let pluginMatch = !isSphinxDoc(index) ? await matchPlugin(index) : undefined;
  if (!isSphinxDoc(index) && !pluginMatch && options?.renderPage && options.profiles?.length) {
    const bodyText = (index.body?.textContent ?? "").replace(/\s+/g, " ").trim();
    const hasBrowserPlugin = options.profiles.some((p) => p.browser?.mode && p.browser.mode !== "static");
    if (bodyText.length < 200 || hasBrowserPlugin) {
      checkCancel?.();
      const rendered = await options.renderPage({
        url: entryStampUrl(initialEntry.stamp) ?? entrySource.root,
        scopeOrigin: new URL(entrySource.root).origin,
        readySelector: options.profiles.map((p) => p.marker).join(", "),
      });
      const buf = platform.encodeUtf8(rendered.html);
      const renderedDoc = platform.parseHtml(rendered.html);
      const matched = await matchPlugin(renderedDoc);
      if (matched) {
        index = renderedDoc;
        activeEntry = { bytes: buf, stamp: JSON.stringify([rendered.finalUrl, "browser", platform.sha256Hex(buf)]), basePath: initialEntry.basePath };
        pluginMatch = matched;
      }
    }
  }

  if (pluginMatch) {
    const site = await readPluginSite(entrySource, index, activeEntry, pluginMatch, platform, checkCancel, options?.renderPage);
    const entryDoc = site.entry.bytes ? platform.parseHtml(platform.decodeUtf8(site.entry.bytes)) : index;
    return { ...site, siteTitle: siteTitleFor(entryDoc) };
  }
  if (options?.expectedProfileId && options.expectedProfileId !== "sphinx") {
    throw new Error(`该站点依赖扩展画像「${options.expectedProfileId}」，请先启用对应插件并关闭安全模式`);
  }
  if (!isSphinxDoc(index)) {
    throw new Error(isBotChallengePage(index) ? "文档站启用了反爬或人机验证，无法直接抓取" : "不支持此站点，请选择 Sphinx 或已启用插件支持的文档首页");
  }

  const names = getDocnames(platform.decodeUtf8((await entrySource.read(sphinx.index)).bytes!));
  const linked = new Set<string>();
  const base = activeEntry.basePath ?? "index.html";
  for (const anchor of index.querySelectorAll("a[href]")) {
    const ref = entrySource.resolve(base, anchor.getAttribute("href")!);
    if (ref) linked.add(ref.relative);
  }
  let htmlVotes = 0, dirHtmlVotes = 0;
  for (const name of names) {
    if (name === "index") continue;
    if (linked.has(`${name}.html`)) htmlVotes++;
    else if (linked.has(`${name}/index.html`)) dirHtmlVotes++;
  }
  const probeInScope = async (p: string): Promise<string | null> => {
    try { return entrySource.probe ? await entrySource.probe(p) : (await entrySource.exists(p)) ? p : null; }
    catch (err) { if (errorCode(err) === "ERR_OUT_OF_SCOPE") return null; throw err; }
  };
  const existsInScope = async (p: string) => Boolean(await probeInScope(p));
  const paths = new Set(["index.html"]);
  let checked = 0;
  const unlinkedNames = names.filter((n) => n !== "index" && !linked.has(`${n}.html`) && !linked.has(`${n}/index.html`));
  if (unlinkedNames.length <= 16) {
    await inOrder(names, width, async (name) => {
      checkCancel?.();
      let page = `${name}.html`;
      if (!paths.has(page) && !linked.has(page)) {
        activity?.({ phase: "paths", resource: page, checked, total: names.length });
        const resolvedHtml = await probeInScope(page);
        if (resolvedHtml) { page = resolvedHtml; } else {
          page = `${name}/index.html`;
          activity?.({ phase: "paths", resource: page, checked, total: names.length });
          const resolvedDir = await probeInScope(page);
          if (!resolvedDir) throw new Error(`找不到索引中的页面：${name}`);
          page = resolvedDir;
        }
      }
      return page;
    }, (page) => { paths.add(page); checked++; });
  } else {
    let defaultDirHtml = dirHtmlVotes > htmlVotes;
    if (htmlVotes === 0 && dirHtmlVotes === 0 && unlinkedNames.length > 0) {
      checkCancel?.();
      const sample = unlinkedNames[0];
      if (!(await existsInScope(`${sample}.html`)) && (await existsInScope(`${sample}/index.html`))) defaultDirHtml = true;
    }
    for (const name of names) {
      if (name === "index") continue;
      if (linked.has(`${name}/index.html`) && !linked.has(`${name}.html`)) paths.add(`${name}/index.html`);
      else if (linked.has(`${name}.html`)) paths.add(`${name}.html`);
      else paths.add(defaultDirHtml ? `${name}/index.html` : `${name}.html`);
    }
    activity?.({ phase: "paths", resource: sphinx.index, checked: names.length, total: names.length });
  }
  const altPath = (p: string) =>
    p.endsWith("/index.html") ? `${p.slice(0, -11)}.html` : p.endsWith(".html") ? `${p.slice(0, -5)}/index.html` : null;
  const readSphinxPage = async (pagePath: string, previous?: string) => {
    try { return await entrySource.read(pagePath, previous); }
    catch (err) {
      if (!skippableError(err) || pagePath === "index.html") throw err;
      const alt = altPath(pagePath);
      if (!alt) throw err;
      return entrySource.read(alt, previous);
    }
  };
  const sphinxPageExists = async (pagePath: string) => {
    if (await existsInScope(pagePath)) return true;
    const alt = pagePath === "index.html" ? null : altPath(pagePath);
    return alt ? existsInScope(alt) : false;
  };
  return {
    profile: sphinx as typeof sphinx & { title?: string; callouts?: string },
    mergeSidebar: false,
    scope: null as string | null,
    scopeOf: undefined,
    readSidebar: undefined,
    fallbackBody: undefined,
    checkPageScope: undefined,
    transformBody: normalizeSphinxBody,
    source: entrySource,
    entryPath: "index.html",
    isExcluded: undefined,
    renderPage: undefined,
    browserMode: "static" as SiteProfileBrowserMode,
    browserOpts: undefined,
    pageUrl: null,
    readPage: readSphinxPage,
    pageExists: sphinxPageExists,
    resolve: entrySource.resolve,
    resolvePage: entrySource.resolve,
    paths,
    siteTitle: siteTitleFor(index),
    entry: activeEntry,
    tree: indexNavigation(index, source, base, paths),
  };
}

function assetLoader(
  source: SiteSource,
  platform: SitePlatform,
  store: SiteStore,
  assetDir: string,
  writeAsset: (stored: string, bytes: Uint8Array) => Promise<void>,
  onRead?: (relative: string) => void,
) {
  type Asset = PageInputs["assets"][string];
  const cache = new Map<string, Promise<Asset | Error>>();
  const writes = new Map<string, Promise<void>>();
  const writeOnce = (stored: string, bytes: Uint8Array) => {
    let write = writes.get(stored);
    if (!write) {
      write = writeAsset(stored, bytes);
      writes.set(stored, write);
    }
    return write;
  };
  async function fetchAsset(key: string, prior?: Asset, inline?: InlineImage) {
    if (key.startsWith("data:") || key.startsWith("data-bad:")) {
      if (inline instanceof Error) return inline;
      if (inline) {
        const stored = `${key.slice(5)}${inline.ext}`;
        await writeOnce(stored, inline.bytes);
        return { stamp: key, stored };
      }
      if (prior) {
        if (await store.hasAssetFile(assetDir, prior.stored)) return prior;
        return new Error(`缺少已归档的内联图片：${prior.stored}`);
      }
      return new Error(`缺少内联图片内容：${key}`);
    }
    const originAsset = key.startsWith("origin:"), external = key.startsWith("https://");
    const relative = originAsset ? key.slice(7) : external ? key : key.slice(2);
    onRead?.(relative);
    let resource: SiteResource;
    try {
      resource = originAsset ? await source.originImages!.read(relative, prior?.stamp)
        : external ? await source.externalImages.read(relative, prior?.stamp)
          : await source.read(relative, prior?.stamp);
    } catch (cause) {
      if (originAsset || external) {
        return new Error(`无法归档${originAsset ? "站内" : "外部"}图片 ${relative}：${cause instanceof Error ? cause.message : cause}`, { cause });
      }
      if (cause instanceof Error && errorCode(cause) === "ENOENT") return cause;
      throw cause;
    }
    if (!resource.bytes && prior) return prior;
    if (!resource.bytes) throw new Error(`缺少资源内容：${relative}`);
    const stored = `${platform.sha256Hex(resource.bytes)}${resource.imageExt ?? pathExtname(relative).toLowerCase()}`;
    await writeOnce(stored, resource.bytes);
    return { stamp: resource.stamp, stored };
  }
  return async (key: string, prior?: Asset, inline?: InlineImage) => {
    let pending = cache.get(key);
    if (!pending) { pending = fetchAsset(key, prior, inline); cache.set(key, pending); }
    const asset = await pending;
    if (asset instanceof Error) { if (prior) throw asset; return null; }
    return asset;
  };
}

function detectCalloutVariant(cls: string): string | null {
  const tokens = new Set(cls.toLowerCase().split(/\s+/).filter(Boolean));
  const has = (...names: string[]) => names.some((n) => tokens.has(n));
  if (has("danger", "error")) return "mb-callout-danger";
  if (has("warning", "caution", "attention")) return "mb-callout-warning";
  if (has("tip", "hint", "success")) return "mb-callout-tip";
  if (has("important", "example")) return "mb-callout-important";
  if (has("info", "seealso")) return "mb-callout-info";
  return null;
}

async function extractPage(
  site: Awaited<ReturnType<typeof readSite>>,
  source: SiteSource,
  platform: SitePlatform,
  siteId: string,
  page: { path: string },
  byPath: Map<string, string>,
  assetDir: string,
  loadAsset: ReturnType<typeof assetLoader>,
  resource: SiteResource,
  prior?: PageInputs | null,
  width = 1,
  lazyAssets = false,
  initialSiteRoot?: string,
) {
  let doc = platform.parseHtml(platform.decodeUtf8(resource.bytes!));
  const profile = site.profile;
  const base = resource.basePath ?? page.path;
  let body = selectProfileBody(doc, profile.body);
  if ((!body || !body.textContent?.trim()) && !prior && metaRefreshHref(doc)) return null;
  const fallbackBodyEl = !body ? (site.fallbackBody?.(doc) ?? null) : null;
  if ((!body || !body.textContent?.trim()) && !fallbackBodyEl && site.browserMode && site.browserMode !== "static" &&
    site.renderPage && site.pageUrl && (!site.checkPageScope || Boolean(doc.querySelector(profile.marker)))) {
    const renderUrl = entryStampUrl(resource.stamp) ?? site.pageUrl(base, "")?.href;
    if (renderUrl) {
      const rendered = await site.renderPage({
        url: renderUrl,
        scopeOrigin: new URL(site.source.root).origin,
        scopePrefix: new URL(site.source.root).pathname,
        readySelector: site.browserOpts?.readySelector ?? profile.body,
        settleMs: site.browserOpts?.settleMs,
      });
      doc = platform.parseHtml(rendered.html);
      body = selectProfileBody(doc, profile.body);
    }
  }
  if (site.checkPageScope) {
    if (!site.checkPageScope(doc, page.path, Boolean(prior))) return null;
  } else if (site.scope && site.scopeOf && site.scopeOf(doc) !== site.scope) {
    return null;
  }
  const next = doc.querySelector(profile.next)?.getAttribute("href");
  const inputs: PageInputs = {
    stamp: resource.stamp,
    next: next ? (site.resolvePage(base, next)?.relative ?? null) : null,
    assets: Object.create(null),
    imagesComplete: true,
  };
  if (site.readSidebar) inputs.sidebar = site.readSidebar(doc, (href) => site.resolvePage(base, href));
  else if (profile.id === "sphinx") inputs.sphinxNav = extractSphinxPageNav(doc, page.path, (href) => site.resolvePage(base, href), page.path === site.entryPath);
  if (!body && fallbackBodyEl) body = fallbackBodyEl;
  if (!body) throw new Error(`未找到文档正文：${page.path}`);
  body.querySelectorAll(profile.remove).forEach((el) => el.remove());
  for (const noise of Array.from(body.querySelectorAll('[hidden], [style*="display:none" i], [style*="display: none" i], pre button, .copybtn, [class*="copyButton" i], button[aria-label*="copy" i], button[title*="copy" i]'))) {
    noise.remove();
  }
  site.transformBody?.(body, doc);

  const calloutEls = new Map<Element, string | null>(), calloutTitleEls = new Set<Element>();
  if (profile.callouts) {
    try {
      for (const el of Array.from(body.querySelectorAll(profile.callouts))) {
        if (el.classList.contains("mb-callout")) continue;
        const variant = detectCalloutVariant(el.getAttribute("class") || "");
        const titleEl = el.querySelector(".admonition-title, .custom-block-title");
        if (titleEl) calloutTitleEls.add(titleEl);
        if (!ALLOWED_TAGS.has(el.localName.toLowerCase())) {
          const box = doc.createElement("div");
          box.append(...Array.from(el.childNodes));
          el.replaceWith(box);
          calloutEls.set(box, variant);
        } else calloutEls.set(el, variant);
      }
    } catch { /* ignore invalid callout selector */ }
  }

  const title =
    (profile.title ? body.querySelector(profile.title)?.textContent?.trim() || doc.querySelector(profile.title)?.textContent?.trim() : null) ||
    body.querySelector("h1")?.textContent?.trim() || doc.querySelector("title")?.textContent?.trim() || page.path;
  const images: { el: Element; key: string | null; lazy?: LazyAssetEntry }[] = [];
  const inlineAssets = new Map<string, InlineImage>();
  const lazyEntries: LazyAssetEntry[] = [];
  const initialRootUrl = lazyAssets && initialSiteRoot && /^https?:\/\//i.test(initialSiteRoot) ? new URL(initialSiteRoot) : null;

  for (const el of Array.from(body.querySelectorAll("*"))) {
    const tag = el.localName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) { el.replaceWith(...Array.from(el.childNodes)); continue; }
    const id = el.getAttribute("id"), href = el.getAttribute("href");
    const src = el.getAttribute("src") || firstSrcsetUrl(el.getAttribute("srcset"));
    const preserved = new Set((el.getAttribute("class") ?? "").split(/\s+/).filter((t) => ALLOWED_READER_CLASSES.has(t)));
    for (const attr of Array.from(el.attributes)) {
      if (!["alt", "title", "colspan", "rowspan"].includes(attr.name)) el.removeAttribute(attr.name);
    }
    if (calloutEls.has(el)) { preserved.add("mb-callout"); const v = calloutEls.get(el); if (v) preserved.add(v); }
    if (calloutTitleEls.has(el)) preserved.add("mb-callout-title");
    if (preserved.size) el.setAttribute("class", [...preserved].join(" "));
    if (id) el.id = `site-anchor-${id}`;
    if (tag === "a" && href) {
      const ref = site.resolvePage(base, href), online = site.pageUrl?.(base, href)?.href, route = ref?.relative;
      const isPageRoute = route && (byPath.has(route) || !/\.[^/]+$/.test(route) || route.endsWith(".html"));
      const target = site.scope && route && isPageRoute && !site.isExcluded?.(route) ? scopedPageId(siteId, route) : route && byPath.get(route);
      if (ref && target) {
        const anchor = ref.fragment ? `site-anchor-${ref.fragment}` : "";
        el.setAttribute("href", `moonbeam-doc://${target}${anchor ? "#" + encodeURIComponent(anchor) : ""}`);
        el.setAttribute("data-linked-doc-id", target);
        if (online) el.setAttribute("data-site-url", online);
        if (anchor) el.setAttribute("data-linked-heading", anchor);
      } else if (online) el.setAttribute("href", online);
      else if (/^(?:https?:\/\/|mailto:)/i.test(href)) el.setAttribute("href", href);
    }
    if (tag === "img") {
      const inline = src ? decodeDataImage(src, platform) : null;
      if (inline) { inlineAssets.set(inline.key, inline.value); images.push({ el, key: inline.key }); continue; }
      const ref = src && site.resolve(base, src);
      const originUrl = !ref && src ? source.originImages?.resolve(base, src) : null;
      let originIsAsset = false;
      if (originUrl) try { originIsAsset = ASSET_EXT_RE.test(decodeURIComponent(new URL(originUrl).pathname)); } catch { originIsAsset = false; }
      const key = ref && ASSET_EXT_RE.test(ref.relative) ? `./${ref.relative}`
        : originUrl && originIsAsset ? `origin:${originUrl}`
          : src && !ref && !originUrl ? source.externalImages.resolve(src) : null;
      let lazy: LazyAssetEntry | undefined;
      if (lazyAssets && key) {
        let remoteUrl: string | null = null, kind: LazyAssetEntry["kind"] = "external";
        if (ref && ASSET_EXT_RE.test(ref.relative)) {
          const targetUrl = new URL(encodePath(ref.relative), source.root);
          remoteUrl = targetUrl.href;
          kind = initialRootUrl && inScope(initialRootUrl, targetUrl) ? "site"
            : initialRootUrl && targetUrl.origin !== initialRootUrl.origin && targetUrl.protocol === "https:" && !targetUrl.port ? "external" : "origin";
        } else if (originUrl && originIsAsset) { remoteUrl = originUrl; kind = "origin"; }
        else if (key.startsWith("https://")) { remoteUrl = key; kind = "external"; }
        if (remoteUrl) lazy = { stored: `${platform.sha256Hex(`${kind}:${remoteUrl}`).slice(0, 32)}.cache`, remoteUrl, kind };
      }
      images.push({ el, key, lazy });
    }
  }

  await inOrder(
    images.filter((img) => !img.lazy),
    width,
    async ({ key }) => (key ? loadAsset(key, prior?.assets[key], inlineAssets.get(key)) : null),
    (asset, { el, key }) => {
      if (asset && key) {
        inputs.assets[key] = asset;
        el.setAttribute("src", `moonbeam-asset://files/${assetDir}/${asset.stored}`);
      } else {
        if (key) inputs.imagesComplete = false;
        el.replaceWith(doc.createTextNode(el.getAttribute("alt") ?? ""));
      }
    },
  );
  for (const { el, key, lazy } of images) {
    if (!lazy || !key) continue;
    inputs.assets[key] = { stamp: lazy.remoteUrl, stored: lazy.stored, lazy: true };
    lazyEntries.push(lazy);
    el.setAttribute("src", `moonbeam-asset://files/${assetDir}/${lazy.stored}`);
  }

  const headings: string[] = [], blocks: { headingPath: string; text: string }[] = [];
  for (const el of body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,pre,li,dt,dd,blockquote,table")) {
    if (el.parentElement?.closest("[data-block-index]")) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (/^h[1-6]$/.test(el.localName)) {
      headings.length = Number(el.localName[1]) - 1;
      headings.push(text);
      if (!el.id) el.id = `site-heading-${blocks.length}`;
    }
    el.setAttribute("data-block-index", String(blocks.length));
    blocks.push({ text, headingPath: headings.filter(Boolean).join(" > ") });
  }
  return { html: body.innerHTML, chunks: groupFlowBlocks(blocks).chunks, title, inputs, lazyEntries };
}

function createNavCollector(site: Awaited<ReturnType<typeof readSite>>) {
  const next = new Map<string, string | null>();
  const docusNav = site.mergeSidebar ? new SidebarMerge() : null;
  const sphinxNav = site.profile.id === "sphinx" ? new SphinxNavigation(site.tree, site.entryPath) : null;
  return {
    next,
    add(pagePath: string, title: string, inputs: PageInputs) {
      next.set(pagePath, inputs.next ?? null);
      docusNav?.add(pagePath, title, inputs.sidebar ?? []);
      sphinxNav?.add(pagePath, title, inputs.sphinxNav ?? null);
    },
    entries(members?: Set<string>) {
      return docusNav?.entries() ?? sphinxNav?.entries() ?? (members ? site.tree.filter((n) => !n.path || members.has(n.path)) : undefined);
    },
  };
}

async function readSitePageOrSkip(
  site: Awaited<ReturnType<typeof readSite>>,
  pagePath: string,
  previousStamp?: string,
  allowSkip = true,
): Promise<SiteResource | null> {
  try {
    return pagePath === site.entryPath ? site.entry : await site.readPage(pagePath, previousStamp);
  } catch (err) {
    if (allowSkip && pagePath !== site.entryPath && skippableError(err) && (site.profile.id !== "sphinx" || site.paths.size > 16)) {
      return null;
    }
    throw err;
  }
}

/** Import or resume the initial snapshot; never overwrite already published pages. */
export async function importDocSiteCore(
  source: SiteSource,
  store: SiteStore,
  platform: SitePlatform,
  options: DocSiteImportOptions = {},
): Promise<string> {
  const { signal, activity, progress } = options;
  const useLazyAssets = Boolean(options.lazyAssets);
  const width = orderLookahead;
  let incompleteSiteId: string | undefined;
  try {
    signal?.throwIfAborted();
    const site = await readSite(source, platform, () => signal?.throwIfAborted(), activity, width, options);
    signal?.throwIfAborted();
    const { paths, siteTitle, tree } = site;
    const siteId = await store.beginSite(
      source.root, siteTitle, site.profile.id, [...paths].map((p) => ({ path: p, title: p })),
      tree, site.scope, site.scope ? scopedPageId : undefined, useLazyAssets,
    );
    const pages = await store.listSitePages(siteId);
    const byPath = new Map(pages.map((p) => [p.path, p.id]));
    const assetDir = `site-${siteId}-assets`;
    let readyCount = pages.filter((p) => p.ready).length;
    const loadAsset = assetLoader(site.source, platform, store, assetDir,
      (stored, bytes) => store.writeDirectAsset(assetDir, stored, bytes),
      (resource) => activity?.({ phase: "asset", resource, ready: readyCount, total: byPath.size }),
    );
    const unread = pages.filter((p) => !p.ready);
    if (unread.length) incompleteSiteId = siteId;
    const reportPage = (i: number) => {
      if (i < unread.length) activity?.({ phase: "page", resource: unread[i].path, ready: readyCount, total: byPath.size });
    };
    let lastEvent = 0;
    const report = async () => { if (progress) progress((await store.listDocSites(siteId))[0]); };
    await report();
    reportPage(0);
    await inOrder(
      unread, width,
      async (page) => {
        signal?.throwIfAborted();
        const resource = await readSitePageOrSkip(site, page.path);
        return resource ? extractPage(site, site.source, platform, siteId, page, byPath, assetDir, loadAsset, resource, undefined, width, useLazyAssets, source.root) : null;
      },
      async (result, page, i) => {
        signal?.throwIfAborted();
        if (!result) {
          await store.discardPendingSitePage(siteId, page.id);
          byPath.delete(page.path);
          reportPage(i + 1);
          return;
        }
        const { html, title, chunks, inputs, lazyEntries } = result;
        await store.publishInitialPage(siteId, page.id, html, platform.sha256Hex(html), chunks, title, inputs, lazyEntries, signal);
        readyCount++;
        reportPage(i + 1);
        if (readyCount < byPath.size && Date.now() - lastEvent > 250) { await report(); lastEvent = Date.now(); }
      },
    );
    if (unread.length) {
      activity?.({ phase: "navigation", ready: readyCount, total: byPath.size });
      signal?.throwIfAborted();
      const navCol = createNavCollector(site);
      const published = new Map((await store.siteSnapshot(siteId)).pages.map((p) => [p.path, p]));
      for (const pagePath of paths) {
        const p = published.get(pagePath);
        if (p?.inputs && !p.removed) navCol.add(pagePath, p.title, JSON.parse(p.inputs));
      }
      const entries = navCol.entries();
      await store.setInitialNavigation(siteId, pageNavigation(new Set(byPath.keys()), entries ?? await store.siteNavEntries(siteId), navCol.next, site.entryPath), entries);
      await report();
    }
    return siteId;
  } catch (error) {
    if (!signal?.aborted) throw error;
    if (incompleteSiteId) await store.deleteSite(incompleteSiteId);
    throw signal.reason;
  }
}

export async function resyncDocSiteCore(
  siteId: string,
  sourceFactory: (root: string) => SiteSource,
  store: SiteStore,
  platform: SitePlatform,
  options: DocSiteResyncOptions = {},
): Promise<string> {
  const checkCancel = () => { options.signal?.throwIfAborted(); options.checkCancel?.(); };
  checkCancel();
  const previous = await store.siteSnapshot(siteId);
  if (previous.pages.some((p) => !p.filePath)) throw new Error("请先继续完成首次导入");
  if (!/^https?:\/\//i.test(previous.root)) throw new Error("仅支持同步 HTTP(S) 文档站");
  const useLazyAssets = Boolean(options.lazyAssets ?? await store.isSiteLazyAssets(siteId));
  const source = sourceFactory(previous.root);
  const resyncWidth = options.onPrepared ? 1 : orderLookahead;
  const site = await readSite(source, platform, checkCancel, undefined, resyncWidth, {
    profiles: options.profiles, renderPage: options.renderPage, expectedProfileId: previous.profile,
  });
  if (site.profile.id !== previous.profile || site.scope !== previous.scope) {
    throw new Error("文档首页的语言、版本或站点类型已变化，请单独添加");
  }
  const { paths, siteTitle } = site;
  const existing = new Map(previous.pages.map((p) => [p.path, p]));
  const byPath = new Map([...paths].map((p) => [p, existing.get(p)?.id ?? (site.scope ? scopedPageId(siteId, p) : platform.randomUuid())]));
  const missing = previous.pages.filter((p) => !p.removed && !paths.has(p.path));
  const membershipChanged = !!missing.length || [...paths].some((p) => !existing.has(p) || existing.get(p)?.removed);
  const assetDir = `site-${siteId}-assets`;
  const changes: PageChange[] = [], retired = new Set<string>(), lazyRegistrations: LazyAssetEntry[] = [];
  const stage: SiteStageHandle = await store.startStage(siteId);
  try {
    const loadAsset = assetLoader(site.source, platform, store, assetDir, (stored, bytes) => stage.writeAsset(stored, bytes));
    const navCol = createNavCollector(site);
    await inOrder(
      [...paths], resyncWidth,
      async (pagePath) => {
        checkCancel();
        const old = existing.get(pagePath);
        const prior: PageInputs | null = old?.inputs ? JSON.parse(old.inputs) : null;
        const compare = !old?.removed && (!membershipChanged || !!site.scope) && prior?.imagesComplete === true &&
          (!site.mergeSidebar || prior.sidebar !== undefined) && (site.profile.id !== "sphinx" || prior.sphinxNav !== undefined);
        let resource = await readSitePageOrSkip(site, pagePath, compare ? prior.stamp : undefined, !prior);
        if (!resource) return { kind: "missing" as const, old };
        if (compare && old && prior.stamp === resource.stamp) {
          const ok = await Promise.all(Object.entries(prior.assets).map(async ([rel, a]) => a.lazy ? true : (await loadAsset(rel, a))?.stamp === a.stamp));
          if (ok.every(Boolean)) return { kind: "unchanged" as const, old, prior };
        }
        if (!resource.bytes) resource = await site.readPage(pagePath);
        const result = await extractPage(site, site.source, platform, siteId, { path: pagePath }, byPath, assetDir, loadAsset, resource, prior, resyncWidth, useLazyAssets, previous.root);
        if (!result) return { kind: "missing" as const, old };
        const id = byPath.get(pagePath)!, hash = platform.sha256Hex(result.html);
        if (old && !old.removed && old.hash === hash && old.title === result.title && old.inputs === JSON.stringify(result.inputs)) {
          return { kind: "same" as const, result };
        }
        if (hash !== old?.hash) {
          await stage.writePage(id, hash, result.html, result.chunks);
        }
        return { kind: "changed" as const, id, hash, old, result };
      },
      async (outcome, pagePath, order) => {
        checkCancel();
        if (outcome.kind === "unchanged") { navCol.add(pagePath, outcome.old.title, outcome.prior); return; }
        if (outcome.kind === "missing") { if (outcome.old && !outcome.old.removed) missing.push(outcome.old); return; }
        const { result } = outcome;
        navCol.add(pagePath, result.title, result.inputs);
        if (outcome.kind === "same") return;
        const { id, hash, old } = outcome;
        const change: PageChange = { id, path: pagePath, order, title: result.title, inputs: result.inputs };
        if (hash !== old?.hash) {
          const name = `${id}-${hash}.html`, filePath = `files/${name}`;
          stage.addPage(name, filePath);
          change.content = { filePath, hash };
          if (old?.filePath) retired.add(old.filePath);
        }
        for (const a of Object.values(result.inputs.assets)) if (!a.lazy) stage.addAsset(a.stored, `files/${assetDir}/${a.stored}`);
        for (const entry of result.lazyEntries) lazyRegistrations.push(entry);
        if (old?.filePath) for (const f of await store.siteAssetRefs(siteId, old)) retired.add(f);
        changes.push(change);
        options.onPrepared?.(pagePath);
      },
    );
    await inOrder(
      missing, resyncWidth,
      async (page) => {
        checkCancel();
        if (!paths.has(page.path) && (await site.pageExists(page.path))) throw new Error(`页面仍存在但已不在索引中：${page.path}`);
        return page.filePath ? store.siteAssetRefs(siteId, page) : [];
      },
      (refs, page) => { if (page.filePath) retired.add(page.filePath); for (const f of refs) retired.add(f); },
    );
    checkCancel();
    const changedPaths = new Set(changes.map((p) => p.path));
    const members = new Set(navCol.next.keys());
    const tree = navCol.entries(members)!;
    const nav = pageNavigation(members, tree, navCol.next, site.entryPath).filter((n) => changedPaths.has(n.path) || existing.get(n.path)?.order !== n.order);
    const treeChanged = JSON.stringify(tree) !== JSON.stringify(await store.siteNavEntries(siteId));
    if (changes.length || missing.length || nav.length || treeChanged || previous.title !== siteTitle) {
      await stage.commit(async () => {
        checkCancel();
        await store.publishSiteDelta(
          siteId, previous.revision, siteTitle, changes, missing.map((p) => p.id),
          stage, checkCancel, nav, treeChanged ? tree : undefined,
        );
        if (lazyRegistrations.length) await store.registerSiteAssets(siteId, lazyRegistrations);
        if (useLazyAssets) {
          const liveStored = new Set<string>();
          for (const page of (await store.siteSnapshot(siteId)).pages) {
            if (!page.inputs) continue;
            for (const a of Object.values((JSON.parse(page.inputs) as PageInputs).assets)) if (a.lazy) liveStored.add(a.stored);
          }
          await store.pruneSiteAssets(siteId, liveStored);
        }
      }, [...retired], checkCancel);
    }
    return siteId;
  } finally {
    await stage.abort();
  }
}
