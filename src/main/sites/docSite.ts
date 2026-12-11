/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseHTML } from "linkedom";
import { groupFlowBlocks } from "../../shared/flowChunks";
import type { LibraryDatabase } from "../db";
import type { DocSite, SiteImportActivity } from "../../shared/types";
import type { SiteProfile, SiteProfileBrowserMode } from "../../shared/plugins";
import sphinx from "./sphinx.json";
import docusaurus from "./docusaurus.json";
import {
  docusaurusScope,
  readDocusaurus,
  selectProfileBody,
} from "./docusaurus";
import {
  DocusaurusNavigation,
  readDocusaurusSidebar,
} from "./docusaurusNavigation";
import {
  SphinxNavigation,
  extractSphinxPageNav,
  type SphinxNavData,
} from "./sphinxNavigation";
import { matchPluginProfile, readPluginSidebar, readPluginSite } from "./pluginSite";
import type { ProxyResolver } from "./siteConnection";
import { imageExtension } from "./siteImage";
import {
  encodePath,
  inScope,
  localSiteSource,
  httpSiteSource,
  type Resource,
  type SiteRenderFn,
  type SiteSource,
} from "./siteSource";
import { inOrder, orderLookahead } from "./importConcurrency";
import { indexNavigation, pageNavigation } from "./siteNavigation";
import { scopedPageId, type PageInputs, type PageChange } from "./snapshot";
import { startSiteStage, siteAssetRefs } from "./siteStage";

// Sphinx writes JSON (or in Sphinx < 5, a JS object literal with unquoted keys)
// inside Search.setIndex(...). Never evaluate the JavaScript wrapper.
function getDocnames(source: string): string[] {
  const match = /^\s*Search\.setIndex\s*\(([\s\S]*)\)\s*;?\s*$/.exec(source);
  const payload = match?.[1];
  let docnames: unknown = null;
  if (payload) {
    try {
      docnames = JSON.parse(payload)?.docnames;
    } catch {
      const arrMatch =
        /(?:^|[{,\s])(?:"docnames"|'docnames'|docnames)\s*:\s*(\[(?:\s*"(?:\\.|[^"\\])*"\s*(?:,\s*"(?:\\.|[^"\\])*"\s*)*)?\])/.exec(
          payload,
        );
      if (arrMatch) {
        try {
          docnames = JSON.parse(arrMatch[1]);
        } catch {
          docnames = null;
        }
      }
    }
  }
  if (
    !Array.isArray(docnames) ||
    !docnames.every(
      (name: unknown) =>
        typeof name === "string" &&
        !name.includes("\\") &&
        !name.includes(":") &&
        name.split("/").every((part) => part && part !== "." && part !== ".."),
    )
  )
    throw new Error("不支持此 Sphinx 搜索索引格式");
  return docnames;
}

function isBotChallengePage(doc: Document): boolean {
  if (
    doc.querySelector(
      'link[href*="/.within.website/"], script[src*="/.within.website/"], script[src*="/cdn-cgi/challenge-platform"]',
    )
  )
    return true;
  const title = doc.querySelector("title")?.textContent?.trim() ?? "";
  return /^(?:making sure you(?:'|’)?re not a bot!?|just a moment\.{0,3}|attention required!?)$/i.test(
    title,
  );
}

const CARD_ELEMENT_RE = /(?:^|[\s_-])(?:doc-card|card|tile)(?:$|[\s_-])/i;
const CARD_CONTAINER_RE = /(?:^|[\s_-])(?:doc-card-grid|cards)(?:$|[\s_-])/i;
const INLINE_BLOCK_SKIP_RE = /^(?:h[1-6]|p|div|ul|ol|pre|blockquote|table|hr|section|figure|dl)$/i;
const HOVER_ICON_CLASS_RE = /iconHover|hover[-_]?icon|--hover/i;
const ONLY_LIGHT_CLASS_RE = /\bonly-light\b|themedComponent--light/i;
const ONLY_DARK_CLASS_RE = /\bonly-dark\b|themedComponent--dark/i;

function normalizeCardLayout(body: Element, doc: Document) {
  const cardLinks = new Set<Element>();
  const cardElements = new Set<Element>();
  const hasCardAncestor = (el: Element) => {
    for (let p = el.parentElement; p && p !== body; p = p.parentElement) {
      if (cardElements.has(p)) return true;
    }
    return false;
  };
  for (const el of Array.from(body.querySelectorAll("*"))) {
    if (el.closest("pre, code, table")) continue;
    const cls = el.getAttribute("class") ?? "";
    const parentCls = el.parentElement?.getAttribute("class") ?? "";
    const isCardLink =
      el.localName === "a" &&
      !hasCardAncestor(el) &&
      (CARD_ELEMENT_RE.test(cls) ||
        CARD_CONTAINER_RE.test(parentCls) ||
        Boolean(el.querySelector("h1, h2, h3, h4, h5, h6, p, div")));
    if (isCardLink) {
      cardLinks.add(el);
      cardElements.add(el);
    } else if (CARD_ELEMENT_RE.test(cls) && !CARD_CONTAINER_RE.test(cls)) {
      cardElements.add(el);
    }
  }
  for (const card of cardElements) {
    const nodes = Array.from(card.childNodes);
    for (let i = 0; i < nodes.length - 1; i++) {
      const curr = nodes[i];
      const next = nodes[i + 1];
      if (curr.nodeType !== 1 || next.nodeType !== 1) continue;
      const prevEl = curr as Element;
      const nextEl = next as Element;
      if (
        INLINE_BLOCK_SKIP_RE.test(prevEl.localName) ||
        INLINE_BLOCK_SKIP_RE.test(nextEl.localName) ||
        ["br", "img", "small", "sub", "sup"].includes(nextEl.localName.toLowerCase()) ||
        ["br", "img"].includes(prevEl.localName.toLowerCase())
      )
        continue;
      const nextText = (nextEl.textContent ?? "").trimStart();
      if (!nextText || /^[,.;:!?)\]}]/.test(nextText)) continue;
      const sep =
        (prevEl.localName === "strong" || prevEl.localName === "b") &&
        nextEl.localName === "span"
          ? " — "
          : " ";
      card.insertBefore(doc.createTextNode(sep), nextEl);
    }
    const hasBlockChild = Boolean(
      card.querySelector("h1, h2, h3, h4, h5, h6, p, div, ul, ol, pre, blockquote, table"),
    );
    const inInlineOrBlock = Boolean(
      card.parentElement?.closest("p, li, td, th, dt, dd, h1, h2, h3, h4, h5, h6, a"),
    );
    if (!hasBlockChild && !inInlineOrBlock && (card.textContent ?? "").trim()) {
      if (card.localName === "div") {
        const p = doc.createElement("p");
        p.append(...Array.from(card.childNodes));
        card.replaceWith(p);
      } else if (card.localName === "a") {
        const p = doc.createElement("p");
        card.parentNode?.insertBefore(p, card);
        p.appendChild(card);
      }
    }
  }
  return cardLinks;
}

const allowedTags = new Set(
  "a abbr b blockquote br caption cite code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre samp section small span strong sub summary sup table tbody td th thead tr ul var wbr".split(
    " ",
  ),
);
const assetExt = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;

type ReportActivity = (activity: SiteImportActivity) => void;

type InlineImage = { bytes: Buffer; ext: string } | Error;

function decodeDataImage(
  src: string,
): { key: string; value: InlineImage } | null {
  if (!/^data:image\//i.test(src)) return null;
  const badKey = () =>
    `data-bad:${createHash("sha256").update(src).digest("hex")}`;
  const match =
    /^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9_.+-]+=[^;,]+)*)(;base64)?,([\s\S]*)$/i.exec(
      src,
    );
  if (!match) return { key: badKey(), value: new Error("内联图片格式无效") };
  const [, rawMime, , isBase64, payload] = match;
  if (payload.length > 12 * 1024 * 1024)
    return { key: badKey(), value: new Error("内联图片过大") };
  let bytes: Buffer;
  try {
    bytes = isBase64
      ? Buffer.from(payload.replace(/\s+/g, ""), "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
  } catch {
    return { key: badKey(), value: new Error("内联图片解码失败") };
  }
  if (!bytes.length || bytes.length > 8 * 1024 * 1024)
    return { key: badKey(), value: new Error("内联图片大小超出限制") };
  try {
    const ext = imageExtension(rawMime.toLowerCase(), bytes);
    return {
      key: `data:${createHash("sha256").update(bytes).digest("hex")}`,
      value: { bytes, ext },
    };
  } catch (cause) {
    return {
      key: badKey(),
      value: cause instanceof Error ? cause : new Error(String(cause)),
    };
  }
}

const missingFile = (e: unknown) =>
  ["ENOENT", "ENOTDIR", "EISDIR"].includes(
    (e as NodeJS.ErrnoException)?.code ?? "",
  );
const skippableRemoteError = (e: unknown) =>
  missingFile(e) || (e as NodeJS.ErrnoException)?.code === "ERR_OUT_OF_SCOPE";

function metaRefreshHref(doc: Document): string | null {
  for (const meta of doc.querySelectorAll("meta[http-equiv]")) {
    if (meta.getAttribute("http-equiv")?.trim().toLowerCase() !== "refresh")
      continue;
    const content = meta.getAttribute("content");
    if (!content) continue;
    const match = /^\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*(.+?)\s*$/i.exec(
      content,
    );
    if (!match || Number(match[1]) > 5) continue;
    const target = match[2].replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
    if (target) return target;
  }
  return null;
}

async function openInitialResource(source: SiteSource): Promise<{
  source: SiteSource;
  resource: Resource;
}> {
  if (source.openEntry) return source.openEntry();
  const isRemote = /^https?:/.test(source.root);
  if (source.readEntry) {
    try {
      return { source, resource: await source.readEntry() };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  try {
    return { source, resource: await source.read("index.html") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !isRemote)
      throw error;
  }
  try {
    return { source, resource: await source.read("") };
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      source.readFallbackEntry
    )
      return { source, resource: await source.readFallbackEntry() };
    throw error;
  }
}

async function readInitialEntry(source: SiteSource) {
  let current = await openInitialResource(source);
  const seen = new Set<string>();
  for (let hop = 0; hop < 3; hop++) {
    if (!current.resource.bytes) break;
    const doc = parseHTML(current.resource.bytes.toString("utf8")).document;
    const target = metaRefreshHref(doc);
    if (!target) break;
    if (current.source.followEntryRedirect) {
      const fromUrl =
        entryStampUrl(current.resource.stamp) ?? current.source.root;
      seen.add(fromUrl);
      let abs: URL;
      try {
        abs = new URL(target, fromUrl);
        abs.hash = "";
      } catch {
        break;
      }
      if (seen.has(abs.href)) break;
      current = await current.source.followEntryRedirect(target, fromUrl);
    } else {
      const base = current.resource.basePath ?? "index.html";
      seen.add(base);
      const ref = current.source.resolve(base, target);
      if (!ref || seen.has(ref.relative)) break;
      current = {
        source: current.source,
        resource: await current.source.read(ref.relative),
      };
    }
  }
  return current;
}

function firstSrcsetUrl(raw: string | null) {
  if (!raw) return null;
  for (const part of raw.split(",")) {
    const token = part.trim().split(/\s+/, 1)[0];
    if (token) return token;
  }
  return null;
}

function entryStampUrl(stamp?: string) {
  if (!stamp) return null;
  try {
    const parsed = JSON.parse(stamp);
    return typeof parsed?.[0] === "string" ? parsed[0] : null;
  } catch {
    return null;
  }
}

async function readSite(
  source: SiteSource,
  checkCancel?: () => void,
  activity?: ReportActivity,
  width = 1,
  options?: {
    profiles?: SiteProfile[];
    renderPage?: SiteRenderFn;
    expectedProfileId?: string;
  },
) {
  activity?.({ phase: "home" });
  const { source: entrySource, resource: initialEntry } =
    await readInitialEntry(source);
  const remote = /^https?:\/\//i.test(entrySource.root);
  let activeEntry = initialEntry;
  let index = parseHTML(activeEntry.bytes!.toString("utf8")).document;
  const rawTitle = index.querySelector("title")?.textContent?.trim();
  const siteTitleFor = (doc: Document) =>
    rawTitle ||
    doc.querySelector("title")?.textContent?.trim() ||
    entrySource.root;
  activity?.({ phase: "index" });

  const matchPlugin = async (doc: Document) => {
    for (const p of options?.profiles ?? []) {
      if (await matchPluginProfile(doc, entrySource, p)) return p;
    }
    return undefined;
  };

  let pluginMatch =
    !index.querySelector(docusaurus.marker) &&
    !(
      index.querySelector(sphinx.marker) &&
      selectProfileBody(index, sphinx.body)
    )
      ? await matchPlugin(index)
      : undefined;

  if (
    !index.querySelector(docusaurus.marker) &&
    !(
      index.querySelector(sphinx.marker) &&
      selectProfileBody(index, sphinx.body)
    ) &&
    !pluginMatch &&
    remote &&
    options?.renderPage
  ) {
    const bodyText = (index.body?.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const hasBrowserPlugin = Boolean(
      options.profiles?.some(
        (p) => p.browser?.mode && p.browser.mode !== "static",
      ),
    );
    if (bodyText.length < 200 || hasBrowserPlugin) {
      checkCancel?.();
      const targetUrl = entryStampUrl(initialEntry.stamp) ?? entrySource.root;
      const readySel = [
        docusaurus.marker,
        docusaurus.body,
        ...(options.profiles ?? []).map((p) => p.marker),
      ].join(", ");
      const rendered = await options.renderPage({
        url: targetUrl,
        scopeOrigin: new URL(entrySource.root).origin,
        readySelector: readySel,
      });
      const buf = Buffer.from(rendered.html, "utf8");
      const renderedDoc = parseHTML(rendered.html).document;
      const renderedPluginMatch = !renderedDoc.querySelector(docusaurus.marker)
        ? await matchPlugin(renderedDoc)
        : undefined;
      if (
        renderedDoc.querySelector(docusaurus.marker) ||
        renderedPluginMatch
      ) {
        index = renderedDoc;
        activeEntry = {
          bytes: buf,
          stamp: JSON.stringify([
            rendered.finalUrl,
            "browser",
            createHash("sha256").update(buf).digest("hex"),
          ]),
          basePath: initialEntry.basePath,
        };
        pluginMatch = renderedPluginMatch;
      }
    }
  }

  if (index.querySelector(docusaurus.marker)) {
    const site = await readDocusaurus(
      entrySource,
      index,
      activeEntry,
      checkCancel,
      remote ? options?.renderPage : undefined,
    );
    const tree = [...site.paths].map((path, key) => ({
      key,
      parent: null,
      title: null,
      path,
      fragment: "",
    }));
    const entry = site.entry ?? activeEntry;
    const entryDoc = entry.bytes
      ? parseHTML(entry.bytes.toString("utf8")).document
      : index;
    return {
      ...site,
      profile: site.profile as typeof site.profile & {
        title?: string;
        callouts?: string;
      },
      mergeSidebar: false,
      sidebarSelector: undefined as string | undefined,
      entry,
      tree,
      siteTitle: siteTitleFor(entryDoc),
      scopeOf: docusaurusScope,
      renderPage: remote ? options?.renderPage : undefined,
      browserMode: "auto" as SiteProfileBrowserMode,
      browserOpts: { readySelector: docusaurus.body, settleMs: undefined } as {
        readySelector?: string;
        settleMs?: number;
      },
    };
  }
  if (pluginMatch) {
    const site = await readPluginSite(
      entrySource,
      index,
      activeEntry,
      pluginMatch,
      checkCancel,
      remote ? options?.renderPage : undefined,
    );
    const entryDoc = site.entry.bytes
      ? parseHTML(site.entry.bytes.toString("utf8")).document
      : index;
    return {
      ...site,
      siteTitle: siteTitleFor(entryDoc),
    };
  }
  if (
    options?.expectedProfileId &&
    !["sphinx", "docusaurus"].includes(options.expectedProfileId)
  ) {
    throw new Error(
      `该站点依赖扩展画像「${options.expectedProfileId}」，请先启用对应插件并关闭安全模式`,
    );
  }
  if (
    !index.querySelector(sphinx.marker) ||
    !selectProfileBody(index, sphinx.body)
  ) {
    if (isBotChallengePage(index)) {
      throw new Error("文档站启用了反爬或人机验证，无法直接抓取");
    }
    throw new Error(
      "不支持此站点，请选择 Sphinx、Docusaurus 或已启用插件支持的文档首页",
    );
  }
  const names = getDocnames(
    (await entrySource.read(sphinx.index)).bytes!.toString("utf8"),
  );
  // An in-scope link to the preferred .html path is already a path hint. The
  // later GET still validates the page; unlinked names keep the mixed-layout probe
  // on small/local sites while large remote sites infer the builder suffix to avoid HEAD storms.
  const linked = new Set<string>();
  const base = activeEntry.basePath ?? "index.html";
  if (/^https?:\/\//i.test(entrySource.root)) {
    for (const anchor of index.querySelectorAll("a[href]")) {
      const ref = entrySource.resolve(base, anchor.getAttribute("href")!);
      if (ref) linked.add(ref.relative);
    }
  }
  let htmlVotes = 0;
  let dirHtmlVotes = 0;
  for (const name of names) {
    if (name === "index") continue;
    if (linked.has(`${name}.html`)) htmlVotes++;
    else if (linked.has(`${name}/index.html`)) dirHtmlVotes++;
  }
  const preferDirHtml = dirHtmlVotes > htmlVotes;
  const probeInScope = async (pagePath: string): Promise<string | null> => {
    try {
      if (entrySource.probe) return await entrySource.probe(pagePath);
      return (await entrySource.exists(pagePath)) ? pagePath : null;
    } catch (err) {
      if (remote && (err as NodeJS.ErrnoException)?.code === "ERR_OUT_OF_SCOPE")
        return null;
      throw err;
    }
  };
  const existsInScope = async (pagePath: string) =>
    Boolean(await probeInScope(pagePath));
  const paths = new Set(["index.html"]);
  let checked = 0;
  const unlinkedNames = names.filter(
    (name) =>
      name !== "index" &&
      !linked.has(`${name}.html`) &&
      !linked.has(`${name}/index.html`),
  );
  if (!remote || unlinkedNames.length <= 16) {
    await inOrder(
      names,
      width,
      async (name) => {
        checkCancel?.();
        let page = `${name}.html`;
        if (!paths.has(page) && !linked.has(page)) {
          activity?.({
            phase: "paths",
            resource: page,
            checked,
            total: names.length,
          });
          const resolvedHtml = await probeInScope(page);
          if (resolvedHtml) {
            page = resolvedHtml;
          } else {
            page = `${name}/index.html`;
            activity?.({
              phase: "paths",
              resource: page,
              checked,
              total: names.length,
            });
            const resolvedDir = await probeInScope(page);
            if (!resolvedDir)
              throw new Error(`找不到索引中的页面：${name}`);
            page = resolvedDir;
          }
        }
        return page;
      },
      (page) => {
        paths.add(page);
        checked++;
      },
    );
  } else {
    let defaultDirHtml = preferDirHtml;
    if (htmlVotes === 0 && dirHtmlVotes === 0 && unlinkedNames.length > 0) {
      checkCancel?.();
      const sample = unlinkedNames[0];
      if (
        !(await existsInScope(`${sample}.html`)) &&
        (await existsInScope(`${sample}/index.html`))
      ) {
        defaultDirHtml = true;
      }
    }
    for (const name of names) {
      if (name === "index") continue;
      if (linked.has(`${name}/index.html`) && !linked.has(`${name}.html`))
        paths.add(`${name}/index.html`);
      else if (linked.has(`${name}.html`)) paths.add(`${name}.html`);
      else paths.add(defaultDirHtml ? `${name}/index.html` : `${name}.html`);
    }
    activity?.({
      phase: "paths",
      resource: sphinx.index,
      checked: names.length,
      total: names.length,
    });
  }
  const alternateSphinxPath = (pagePath: string) =>
    pagePath.endsWith("/index.html")
      ? `${pagePath.slice(0, -"/index.html".length)}.html`
      : pagePath.endsWith(".html")
        ? `${pagePath.slice(0, -".html".length)}/index.html`
        : null;
  const readSphinxPage = async (pagePath: string, previous?: string) => {
    try {
      return await entrySource.read(pagePath, previous);
    } catch (err) {
      if (!remote || !skippableRemoteError(err) || pagePath === "index.html")
        throw err;
      const alt = alternateSphinxPath(pagePath);
      if (!alt) throw err;
      return entrySource.read(alt, previous);
    }
  };
  const sphinxPageExists = async (pagePath: string) => {
    if (await existsInScope(pagePath)) return true;
    if (!remote || pagePath === "index.html") return false;
    const alt = alternateSphinxPath(pagePath);
    return alt ? existsInScope(alt) : false;
  };
  return {
    profile: sphinx as typeof sphinx & { title?: string; callouts?: string },
    mergeSidebar: false,
    sidebarSelector: undefined as string | undefined,
    scope: null as string | null,
    scopeOf: undefined,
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
  archiveRoot: string,
  assetDir: string,
  stage?: string,
  onRead?: (relative: string) => void,
) {
  type Asset = PageInputs["assets"][string];
  const cache = new Map<string, Promise<Asset | Error>>();
  const writes = new Map<string, Promise<void>>(); // Different URLs can return identical bytes.
  async function writeAsset(stored: string, bytes: Buffer) {
    let write = writes.get(stored);
    if (!write) {
      const dir = stage ?? path.join(archiveRoot, "files", assetDir);
      write = fs
        .mkdir(dir, { recursive: true })
        .then(() => fs.writeFile(path.join(dir, stored), bytes, { flag: "wx" }))
        .catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
      writes.set(stored, write);
    }
    await write;
  }
  async function fetchAsset(key: string, prior?: Asset, inline?: InlineImage) {
    if (key.startsWith("data:") || key.startsWith("data-bad:")) {
      if (inline instanceof Error) return inline;
      if (inline) {
        const stored = `${key.slice(5)}${inline.ext}`;
        await writeAsset(stored, inline.bytes);
        return { stamp: key, stored };
      }
      if (prior) {
        try {
          await fs.access(
            path.join(archiveRoot, "files", assetDir, prior.stored),
          );
          return prior;
        } catch (cause) {
          return cause instanceof Error ? cause : new Error(String(cause));
        }
      }
      return new Error(`缺少内联图片内容：${key}`);
    }
    const originAsset = key.startsWith("origin:");
    const external = key.startsWith("https://");
    const relative = originAsset ? key.slice(7) : external ? key : key.slice(2);
    onRead?.(relative);
    let resource: Awaited<ReturnType<SiteSource["read"]>>;
    if (originAsset || external) {
      try {
        resource = originAsset
          ? await source.originImages!.read(relative, prior?.stamp)
          : await source.externalImages.read(relative, prior?.stamp);
      } catch (cause) {
        const error = new Error(
          `无法归档${originAsset ? "站内" : "外部"}图片 ${relative}：${cause instanceof Error ? cause.message : cause}`,
          { cause },
        );
        return error;
      }
    } else {
      try {
        resource = await source.read(relative, prior?.stamp);
      } catch (error) {
        // Published web pages can contain dead image links. Keep their alt text
        // and retry on sync, just as for unavailable external images.
        if (
          /^https?:\/\//i.test(source.root) &&
          error instanceof Error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        )
          return error;
        throw error;
      }
    }
    const { bytes, stamp: sourceStamp } = resource;
    if (!bytes && prior) return prior;
    if (!bytes) throw new Error(`缺少资源内容：${relative}`);
    const stored = `${createHash("sha256").update(bytes).digest("hex")}${resource.imageExt ?? path.extname(relative).toLowerCase()}`;
    await writeAsset(stored, bytes);
    return { stamp: sourceStamp, stored };
  }
  return async (key: string, prior?: Asset, inline?: InlineImage) => {
    let pending = cache.get(key);
    if (!pending) {
      pending = fetchAsset(key, prior, inline);
      cache.set(key, pending);
    }
    const asset = await pending;
    if (asset instanceof Error) {
      if (prior) throw asset; // A resync must not discard a previously published image.
      return null;
    }
    return asset;
  };
}

type LazyAssetEntry = {
  stored: string;
  remoteUrl: string;
  kind: "site" | "origin" | "external";
};

async function extractPage(
  site: Awaited<ReturnType<typeof readSite>>,
  source: SiteSource,
  siteId: string,
  page: { path: string },
  byPath: Map<string, string>,
  assetDir: string,
  loadAsset: ReturnType<typeof assetLoader>,
  resource: Awaited<ReturnType<SiteSource["read"]>>,
  prior?: PageInputs | null,
  width = 1,
  lazyAssets = false,
  initialSiteRoot?: string,
) {
  let doc = parseHTML(resource.bytes!.toString("utf8")).document;
  const profile = site.profile;
  const base = resource.basePath ?? page.path;
  let body = selectProfileBody(doc, profile.body);
  if ((!body || !body.textContent?.trim()) && !prior && metaRefreshHref(doc))
    return null;
  const docusaurusStaticMain =
    profile.id === "docusaurus" &&
    Boolean(doc.querySelector(docusaurus.marker)) &&
    !doc.querySelector(profile.body) &&
    (doc.querySelector("main")?.textContent?.replace(/\s+/g, " ").trim().length ??
      0) >= 200;
  if (
    (!body || !body.textContent?.trim()) &&
    !docusaurusStaticMain &&
    site.browserMode &&
    site.browserMode !== "static" &&
    site.renderPage &&
    site.pageUrl &&
    (profile.id !== "docusaurus" || Boolean(doc.querySelector(profile.marker)))
  ) {
    const renderUrl =
      entryStampUrl(resource.stamp) ?? site.pageUrl(base, "")?.href;
    if (renderUrl) {
      const rendered = await site.renderPage({
        url: renderUrl,
        scopeOrigin: new URL(site.source.root).origin,
        scopePrefix: new URL(site.source.root).pathname,
        readySelector: site.browserOpts?.readySelector ?? profile.body,
        settleMs: site.browserOpts?.settleMs,
      });
      doc = parseHTML(rendered.html).document;
      body = selectProfileBody(doc, profile.body);
    }
  }
  if (site.scope && site.scopeOf && site.scopeOf(doc) !== site.scope) {
    // An error/challenge page supplies no positive evidence for removing an existing document.
    if (
      profile.id === "docusaurus" &&
      (!doc.querySelector(docusaurus.marker) ||
        (!doc.querySelector('meta[name="docusaurus_tag"][content]') &&
          !doc.querySelector('meta[name="docsearch:docusaurus_tag"][content]')))
    ) {
      const titleText = doc.querySelector("title")?.textContent?.trim() ?? "";
      const bodyTextLen = (doc.body?.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim().length;
      const looksLikeRealNonDocApp =
        !prior &&
        !metaRefreshHref(doc) &&
        Boolean(
          doc.querySelector("nav, main, article, #__docusaurus, #__next"),
        ) &&
        bodyTextLen >= 200 &&
        !/^(?:just a moment|attention required|access denied|403\b|404\b|502\b|503\b|service unavailable|bad gateway)/i.test(
          titleText,
        );
      if (looksLikeRealNonDocApp) return null;
      throw new Error(`无法确认 Docusaurus 页面范围：${page.path}`);
    }
    return null;
  }
  const isDocusaurus = profile.id === "docusaurus";
  const next = doc.querySelector(profile.next)?.getAttribute("href");
  const inputs: PageInputs = {
    stamp: resource.stamp,
    next: next ? (site.resolvePage(base, next)?.relative ?? null) : null,
    assets: Object.create(null),
    imagesComplete: true,
  };
  if (isDocusaurus)
    inputs.sidebar = readDocusaurusSidebar(doc, (href) =>
      site.resolvePage(base, href),
    );
  else if (site.mergeSidebar && site.sidebarSelector)
    inputs.sidebar = readPluginSidebar(doc, site.sidebarSelector, (href) =>
      site.resolvePage(base, href),
    );
  else if (profile.id === "sphinx")
    inputs.sphinxNav = extractSphinxPageNav(
      doc,
      page.path,
      (href) => site.resolvePage(base, href),
      page.path === site.entryPath,
    );
  if (!body && docusaurusStaticMain) body = doc.querySelector("main");
  if (!body) throw new Error(`未找到文档正文：${page.path}`);
  body.querySelectorAll(profile.remove).forEach((el) => el.remove());
  for (const noiseEl of Array.from(
    body.querySelectorAll(
      '[hidden], [style*="display:none" i], [style*="display: none" i], pre button, .copybtn, [class*="copyButton" i], button[aria-label*="copy" i], button[title*="copy" i]',
    ),
  )) {
    noiseEl.remove();
  }
  const onlyLightImgs = new Set<Element>();
  const onlyDarkImgs = new Set<Element>();
  for (const imgEl of Array.from(body.querySelectorAll("img"))) {
    const cls = imgEl.getAttribute("class") ?? "";
    if (
      HOVER_ICON_CLASS_RE.test(cls) &&
      (imgEl.parentElement?.querySelectorAll("img").length ?? 0) > 1
    ) {
      imgEl.remove();
      continue;
    }
    if (ONLY_LIGHT_CLASS_RE.test(cls)) onlyLightImgs.add(imgEl);
    else if (ONLY_DARK_CLASS_RE.test(cls)) onlyDarkImgs.add(imgEl);
  }
  const cardLinks = normalizeCardLayout(body, doc);
  const calloutEls = new Map<Element, string | null>();
  const calloutTitleEls = new Set<Element>();
  const detectCalloutVariant = (cls: string): string | null => {
    const tokens = new Set(cls.toLowerCase().split(/\s+/).filter(Boolean));
    const has = (...names: string[]) => names.some((n) => tokens.has(n));
    if (has("danger", "error", "alert--danger", "theme-admonition-danger")) return "mb-callout-danger";
    if (has("warning", "caution", "attention", "alert--warning", "theme-admonition-warning", "theme-admonition-caution")) return "mb-callout-warning";
    if (has("tip", "hint", "success", "alert--success", "theme-admonition-tip")) return "mb-callout-tip";
    if (has("important", "example")) return "mb-callout-important";
    if (has("info", "seealso", "alert--info", "theme-admonition-info")) return "mb-callout-info";
    return null;
  };
  if (profile.callouts) {
    try {
      for (const el of Array.from(body.querySelectorAll(profile.callouts))) {
        const variant = detectCalloutVariant(el.getAttribute("class") || "");
        const titleEl = el.querySelector(".admonition-title, .custom-block-title, [class*='admonitionHeading']");
        if (titleEl) calloutTitleEls.add(titleEl);
        if (!allowedTags.has(el.localName.toLowerCase())) {
          const box = doc.createElement("div");
          box.append(...Array.from(el.childNodes));
          el.replaceWith(box);
          calloutEls.set(box, variant);
        } else {
          calloutEls.set(el, variant);
        }
      }
    } catch {
      // ignore invalid callout selector
    }
  }
  const headings: string[] = [];
  const blocks: { headingPath: string; text: string }[] = [];
  const title =
    (profile.title
      ? body.querySelector(profile.title)?.textContent?.trim() ||
        doc.querySelector(profile.title)?.textContent?.trim()
      : null) ||
    body.querySelector("h1")?.textContent?.trim() ||
    doc.querySelector("title")?.textContent?.trim() ||
    page.path;
  const images: { el: Element; key: string | null; lazy?: LazyAssetEntry }[] =
    [];
  const inlineAssets = new Map<string, InlineImage>();
  const lazyEntries: LazyAssetEntry[] = [];
  const initialRootUrl =
    lazyAssets && initialSiteRoot && /^https?:\/\//i.test(initialSiteRoot)
      ? new URL(initialSiteRoot)
      : null;
  // Copy only content markup. Source CSS, event handlers, internal data attributes and remote loads are not trusted.
  for (const el of Array.from(body.querySelectorAll("*"))) {
    const tag = el.localName.toLowerCase();
    if (!allowedTags.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    const id = el.getAttribute("id");
    const href = el.getAttribute("href");
    const src =
      el.getAttribute("src") || firstSrcsetUrl(el.getAttribute("srcset"));
    for (const attr of Array.from(el.attributes)) {
      if (!["alt", "title", "colspan", "rowspan"].includes(attr.name))
        el.removeAttribute(attr.name);
    }
    const preservedClasses: string[] = [];
    if (cardLinks.has(el)) preservedClasses.push("mb-card");
    if (calloutEls.has(el)) {
      preservedClasses.push("mb-callout");
      const calloutVariant = calloutEls.get(el);
      if (calloutVariant) preservedClasses.push(calloutVariant);
    }
    if (calloutTitleEls.has(el)) preservedClasses.push("mb-callout-title");
    if (onlyLightImgs.has(el)) preservedClasses.push("mb-only-light");
    if (onlyDarkImgs.has(el)) preservedClasses.push("mb-only-dark");
    if (preservedClasses.length)
      el.setAttribute("class", preservedClasses.join(" "));
    if (id) el.id = `site-anchor-${id}`;
    if (tag === "a" && href) {
      const ref = site.resolvePage(base, href);
      const online = site.pageUrl?.(base, href)?.href;
      const route = ref?.relative;
      const isPageRoute =
        route &&
        (byPath.has(route) ||
          !/\.[^/]+$/.test(route) ||
          route.endsWith(".html"));
      const target =
        site.scope && route && isPageRoute && !site.isExcluded?.(route)
          ? scopedPageId(siteId, route)
          : route && byPath.get(route);
      if (ref && target) {
        const anchor = ref.fragment ? `site-anchor-${ref.fragment}` : "";
        el.setAttribute(
          "href",
          `moonbeam-doc://${target}${anchor ? "#" + encodeURIComponent(anchor) : ""}`,
        );
        el.setAttribute("data-linked-doc-id", target);
        if (online) el.setAttribute("data-site-url", online);
        if (anchor) el.setAttribute("data-linked-heading", anchor);
      } else if (online) el.setAttribute("href", online);
      else if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))
        el.setAttribute("href", href);
    }
    if (tag === "img") {
      const inline = src ? decodeDataImage(src) : null;
      if (inline) {
        inlineAssets.set(inline.key, inline.value);
        images.push({ el, key: inline.key });
      } else {
        const ref = src && site.resolve(base, src);
        const originUrl =
          !ref && src ? source.originImages?.resolve(base, src) : null;
        // Prefix local and origin keys so a path from the document can never select external transport.
        let originIsAsset = false;
        if (originUrl) {
          try {
            originIsAsset = assetExt.test(
              decodeURIComponent(new URL(originUrl).pathname),
            );
          } catch {
            originIsAsset = false;
          }
        }
        const key =
          ref && assetExt.test(ref.relative)
            ? `./${ref.relative}`
            : originUrl && originIsAsset
              ? `origin:${originUrl}`
              : src && !ref && !originUrl
                ? source.externalImages.resolve(src)
                : null;
        let lazy: LazyAssetEntry | undefined;
        if (lazyAssets && key) {
          let remoteUrl: string | null = null;
          let kind: LazyAssetEntry["kind"] = "external";
          if (ref && assetExt.test(ref.relative)) {
            const targetUrl = new URL(encodePath(ref.relative), source.root);
            remoteUrl = targetUrl.href;
            kind =
              initialRootUrl && inScope(initialRootUrl, targetUrl)
                ? "site"
                : initialRootUrl &&
                    targetUrl.origin !== initialRootUrl.origin &&
                    targetUrl.protocol === "https:" &&
                    !targetUrl.port
                  ? "external"
                  : "origin";
          } else if (originUrl && originIsAsset) {
            remoteUrl = originUrl;
            kind = "origin";
          } else if (key.startsWith("https://")) {
            remoteUrl = key;
            kind = "external";
          }
          if (remoteUrl) {
            const stored = `${createHash("sha256").update(`${kind}:${remoteUrl}`).digest("hex").slice(0, 32)}.cache`;
            lazy = { stored, remoteUrl, kind };
          }
        }
        images.push({ el, key, lazy });
      }
    }
  }
  const syncImages = images.filter((img) => !img.lazy);
  // Fetch non-lazy images concurrently; apply in DOM order so manifests stay deterministic.
  await inOrder(
    syncImages,
    width,
    async ({ key }) =>
      key ? loadAsset(key, prior?.assets[key], inlineAssets.get(key)) : null,
    (asset, { el, key }) => {
      if (asset && key) {
        inputs.assets[key] = asset;
        el.setAttribute(
          "src",
          `moonbeam-asset://files/${assetDir}/${asset.stored}`,
        );
      } else {
        if (key) inputs.imagesComplete = false;
        el.replaceWith(doc.createTextNode(el.getAttribute("alt") ?? ""));
      }
    },
  );
  for (const { el, key, lazy } of images) {
    if (!lazy || !key) continue;
    inputs.assets[key] = {
      stamp: lazy.remoteUrl,
      stored: lazy.stored,
      lazy: true,
    };
    lazyEntries.push(lazy);
    el.setAttribute("src", `moonbeam-asset://files/${assetDir}/${lazy.stored}`);
  }
  for (const el of body.querySelectorAll(
    "h1,h2,h3,h4,h5,h6,p,pre,li,dt,dd,blockquote,table",
  )) {
    // Nested list items/paragraphs belong to the enclosing text block, not both.
    if (el.parentElement?.closest("[data-block-index]")) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (/^h[1-6]$/.test(el.localName)) {
      const level = Number(el.localName[1]);
      headings.length = level - 1;
      headings.push(text);
      if (!el.id) el.id = `site-heading-${blocks.length}`;
    }
    el.setAttribute("data-block-index", String(blocks.length));
    blocks.push({ text, headingPath: headings.filter(Boolean).join(" > ") });
  }
  return {
    html: body.innerHTML,
    chunks: groupFlowBlocks(blocks).chunks,
    title,
    inputs,
    lazyEntries,
  };
}

/** Import or resume the initial snapshot; never overwrite already published pages. */
export async function importDocSite(
  source: SiteSource,
  archiveRoot: string,
  db: LibraryDatabase,
  progress?: (site: DocSite) => void,
  activity?: ReportActivity,
  signal?: AbortSignal,
  options?: {
    profiles?: SiteProfile[];
    renderPage?: SiteRenderFn;
    lazyAssets?: boolean;
  },
) {
  const isRemote = /^https?:\/\//i.test(source.root);
  const useLazyAssets = Boolean(options?.lazyAssets) && isRemote;
  const width = isRemote ? orderLookahead : 1;
  let incompleteSiteId: string | undefined;
  try {
    signal?.throwIfAborted();
    const site = await readSite(
      source,
      () => signal?.throwIfAborted(),
      activity,
      width,
      options,
    );
    signal?.throwIfAborted();
    const { paths, siteTitle, tree, entry } = site;
    const siteId = db.beginSite(
      source.root,
      siteTitle,
      site.profile.id,
      [...paths].map((p) => ({ path: p, title: p })),
      tree,
      site.scope,
      site.scope ? scopedPageId : undefined,
      useLazyAssets,
    );
    const pages = db.listSitePages(siteId);
    const byPath = new Map(pages.map((page) => [page.path, page.id]));
    const assetDir = `site-${siteId}-assets`;
    let readyCount = pages.filter((p) => p.ready).length;
    const loadAsset = assetLoader(
      site.source,
      archiveRoot,
      assetDir,
      undefined,
      (resource) =>
        activity?.({
          phase: "asset",
          resource,
          ready: readyCount,
          total: byPath.size,
        }),
    );
    const unread = pages.filter((page) => !page.ready);
    if (unread.length) incompleteSiteId = siteId;
    const reportPage = (i: number) => {
      if (i < unread.length)
        activity?.({
          phase: "page",
          resource: unread[i].path,
          ready: readyCount,
          total: byPath.size,
        });
    };
    let lastEvent = 0;
    const report = () => {
      if (progress) progress(db.listDocSites(siteId)[0]);
    };
    report();
    reportPage(0);
    await inOrder(
      unread,
      width,
      async (page) => {
        signal?.throwIfAborted();
        let resource: Resource;
        try {
          resource =
            page.path === site.entryPath
              ? entry
              : await site.readPage(page.path);
        } catch (err) {
          if (
            isRemote &&
            page.path !== site.entryPath &&
            skippableRemoteError(err) &&
            (site.profile.id === "docusaurus" || site.paths.size > 16)
          )
            return null;
          throw err;
        }
        return extractPage(
          site,
          site.source,
          siteId,
          page,
          byPath,
          assetDir,
          loadAsset,
          resource,
          undefined,
          width,
          useLazyAssets,
          source.root,
        );
      },
      async (result, page, i) => {
        signal?.throwIfAborted();
        if (!result) {
          db.discardPendingSitePage(siteId, page.id);
          byPath.delete(page.path);
          reportPage(i + 1);
          return;
        }
        const { html, title, chunks, inputs, lazyEntries } = result;
        const filePath = `files/${page.id}.html`;
        const dest = path.join(archiveRoot, filePath);
        const temp = `${dest}.${randomUUID()}.tmp`;
        let moved = false;
        try {
          await fs.writeFile(temp, html);
          signal?.throwIfAborted();
          await fs.rename(temp, dest);
          moved = true;
          if (lazyEntries.length) db.registerSiteAssets(siteId, lazyEntries);
          db.publishInitialPage(
            page.id,
            filePath,
            createHash("sha256").update(html).digest("hex"),
            chunks,
            title,
            inputs,
          );
        } finally {
          if (!moved) await fs.rm(temp, { force: true });
        }
        readyCount++;
        reportPage(i + 1);
        if (readyCount < byPath.size && Date.now() - lastEvent > 250) {
          report();
          lastEvent = Date.now();
        }
      },
    );
    if (unread.length) {
      activity?.({
        phase: "navigation",
        ready: readyCount,
        total: byPath.size,
      });
      signal?.throwIfAborted();
      const next = new Map<string, string | null>();
      const docusNav =
        site.profile.id === "docusaurus" || site.mergeSidebar
          ? new DocusaurusNavigation()
          : null;
      const sphinxNav =
        site.profile.id === "sphinx"
          ? new SphinxNavigation(site.tree, site.entryPath)
          : null;
      const published = new Map(
        db.siteSnapshot(siteId).pages.map((p) => [p.path, p]),
      );
      for (const pagePath of paths) {
        const page = published.get(pagePath);
        if (!page?.inputs || page.removed) continue;
        const inputs: PageInputs = JSON.parse(page.inputs);
        next.set(pagePath, inputs.next ?? null);
        docusNav?.add(pagePath, page.title, inputs.sidebar ?? []);
        sphinxNav?.add(pagePath, page.title, inputs.sphinxNav ?? null);
      }
      const entries = docusNav?.entries() ?? sphinxNav?.entries();
      db.setInitialNavigation(
        siteId,
        pageNavigation(
          new Set(byPath.keys()),
          entries ?? db.siteNavEntries(siteId),
          next,
          site.entryPath,
        ),
        entries,
      );
      report();
    }
    return siteId;
  } catch (error) {
    if (!signal?.aborted) throw error; // Network failures can still be retried.
    // inOrder has drained all page/image writes. Never delete a completed duplicate.
    if (incompleteSiteId) db.deleteSite(incompleteSiteId);
    throw signal.reason;
  }
}

export async function resyncDocSite(
  siteId: string,
  archiveRoot: string,
  db: LibraryDatabase,
  options: {
    resolveProxy?: ProxyResolver;
    signal?: AbortSignal;
    checkCancel?: () => void;
    onPrepared?: (page: string) => void;
    profiles?: SiteProfile[];
    renderPage?: SiteRenderFn;
    lazyAssets?: boolean;
  } = {},
) {
  const checkCancel = () => {
    options.signal?.throwIfAborted();
    options.checkCancel?.();
  };
  checkCancel();
  const previous = db.siteSnapshot(siteId);
  if (previous.pages.some((p) => !p.filePath))
    throw new Error("请先继续完成首次导入");
  const isRemote = /^https?:\/\//i.test(previous.root);
  const useLazyAssets =
    isRemote && Boolean(options.lazyAssets ?? db.isSiteLazyAssets(siteId));
  const source = isRemote
    ? httpSiteSource(previous.root, options.resolveProxy, options.signal)
    : await localSiteSource(previous.root, options.resolveProxy);
  const resyncWidth = options.onPrepared ? 1 : isRemote ? orderLookahead : 1;
  const site = await readSite(source, checkCancel, undefined, resyncWidth, {
    profiles: options.profiles,
    renderPage: options.renderPage,
    expectedProfileId: previous.profile,
  });
  if (site.profile.id !== previous.profile || site.scope !== previous.scope)
    throw new Error("文档首页的语言、版本或站点类型已变化，请单独添加");
  const { paths, siteTitle, entry } = site;
  const existing = new Map(previous.pages.map((p) => [p.path, p]));
  const byPath = new Map(
    [...paths].map((p) => [
      p,
      existing.get(p)?.id ??
        (site.scope ? scopedPageId(siteId, p) : randomUUID()),
    ]),
  );
  const missing = previous.pages.filter(
    (p) => !p.removed && !paths.has(p.path),
  );
  const membershipChanged =
    !!missing.length ||
    [...paths].some((p) => !existing.has(p) || existing.get(p)?.removed);
  const assetDir = `site-${siteId}-assets`;
  const changes: PageChange[] = [],
    retired = new Set<string>(),
    lazyRegistrations: LazyAssetEntry[] = [];
  const stage = await startSiteStage(archiveRoot, siteId, db);
  try {
    const loadAsset = assetLoader(
      site.source,
      archiveRoot,
      assetDir,
      stage.dir,
    );
    const next = new Map<string, string | null>();
    const docusNav =
      site.profile.id === "docusaurus" || site.mergeSidebar
        ? new DocusaurusNavigation()
        : null;
    const sphinxNav =
      site.profile.id === "sphinx"
        ? new SphinxNavigation(site.tree, site.entryPath)
        : null;
    await inOrder(
      [...paths],
      resyncWidth,
      async (pagePath) => {
        checkCancel();
        const old = existing.get(pagePath);
        const prior: PageInputs | null = old?.inputs
          ? JSON.parse(old.inputs)
          : null;
        // If membership changed, links on otherwise unchanged pages may now resolve differently.
        const compare =
          !old?.removed &&
          (!membershipChanged || !!site.scope) &&
          prior?.imagesComplete === true &&
          (!docusNav || prior.sidebar !== undefined) &&
          (!sphinxNav || prior.sphinxNav !== undefined);
        let resource: Resource;
        try {
          resource =
            pagePath === site.entryPath
              ? entry
              : await site.readPage(
                  pagePath,
                  compare ? prior.stamp : undefined,
                );
        } catch (err) {
          if (
            isRemote &&
            pagePath !== site.entryPath &&
            !prior &&
            skippableRemoteError(err) &&
            (site.profile.id === "docusaurus" || site.paths.size > 16)
          )
            return { kind: "missing" as const, old };
          throw err;
        }
        if (compare && old && prior.stamp === resource.stamp) {
          const checkedAssets = await Promise.all(
            Object.entries(prior.assets).map(async ([relative, asset]) =>
              asset.lazy
                ? true
                : (await loadAsset(relative, asset))?.stamp === asset.stamp,
            ),
          );
          if (checkedAssets.every(Boolean)) {
            return { kind: "unchanged" as const, old, prior };
          }
        }
        if (!resource.bytes) resource = await site.readPage(pagePath);
        const result = await extractPage(
          site,
          site.source,
          siteId,
          { path: pagePath },
          byPath,
          assetDir,
          loadAsset,
          resource,
          prior,
          resyncWidth,
          useLazyAssets,
          previous.root,
        );
        if (!result) return { kind: "missing" as const, old };
        const id = byPath.get(pagePath)!;
        const hash = createHash("sha256").update(result.html).digest("hex");
        if (
          old &&
          !old.removed &&
          old.hash === hash &&
          old.title === result.title &&
          old.inputs === JSON.stringify(result.inputs)
        ) {
          return { kind: "same" as const, result };
        }
        if (hash !== old?.hash) {
          const name = `${id}-${hash}.html`;
          await fs.writeFile(path.join(stage.dir, name), result.html);
          await fs.writeFile(
            path.join(stage.dir, `${id}.chunks.json`),
            JSON.stringify(result.chunks),
          );
        }
        return { kind: "changed" as const, id, hash, old, result };
      },
      async (outcome, pagePath, order) => {
        checkCancel();
        if (outcome.kind === "unchanged") {
          next.set(pagePath, outcome.prior.next ?? null);
          docusNav?.add(
            pagePath,
            outcome.old.title,
            outcome.prior.sidebar ?? [],
          );
          sphinxNav?.add(
            pagePath,
            outcome.old.title,
            outcome.prior.sphinxNav ?? null,
          );
          return;
        }
        if (outcome.kind === "missing") {
          if (outcome.old && !outcome.old.removed) missing.push(outcome.old);
          return;
        }
        const { result } = outcome;
        next.set(pagePath, result.inputs.next ?? null);
        docusNav?.add(pagePath, result.title, result.inputs.sidebar ?? []);
        sphinxNav?.add(pagePath, result.title, result.inputs.sphinxNav ?? null);
        if (outcome.kind === "same") return;
        const { id, hash, old } = outcome;
        const change: PageChange = {
          id,
          path: pagePath,
          order,
          title: result.title,
          inputs: result.inputs,
        };
        if (hash !== old?.hash) {
          const name = `${id}-${hash}.html`,
            filePath = `files/${name}`;
          stage.add(path.join(stage.dir, name), filePath);
          change.content = { filePath, hash };
          if (old?.filePath) retired.add(old.filePath);
        }
        for (const asset of Object.values(result.inputs.assets)) {
          if (asset.lazy) continue;
          stage.add(
            path.join(stage.dir, asset.stored),
            `files/${assetDir}/${asset.stored}`,
          );
        }
        for (const entry of result.lazyEntries) lazyRegistrations.push(entry);
        if (old?.filePath) {
          for (const file of await siteAssetRefs(archiveRoot, siteId, old))
            retired.add(file);
        }
        changes.push(change);
        options.onPrepared?.(pagePath);
      },
    );
    // Absence from searchindex alone is not a deletion. If the file is still present,
    // preserve the old snapshot rather than silently deleting a page on incomplete evidence.
    await inOrder(
      missing,
      resyncWidth,
      async (page) => {
        checkCancel();
        if (!paths.has(page.path) && (await site.pageExists(page.path)))
          throw new Error(`页面仍存在但已不在索引中：${page.path}`);
        return page.filePath ? siteAssetRefs(archiveRoot, siteId, page) : [];
      },
      (refs, page) => {
        if (page.filePath) retired.add(page.filePath);
        for (const file of refs) retired.add(file);
      },
    );
    checkCancel();
    const changedPaths = new Set(changes.map((p) => p.path));
    const members = new Set(next.keys());
    const tree =
      docusNav?.entries() ??
      sphinxNav?.entries() ??
      site.tree.filter((node) => !node.path || members.has(node.path));
    const nav = pageNavigation(members, tree, next, site.entryPath).filter(
      (n) => {
        const old = existing.get(n.path);
        return changedPaths.has(n.path) || old?.order !== n.order;
      },
    );
    const treeChanged =
      JSON.stringify(tree) !== JSON.stringify(db.siteNavEntries(siteId));
    if (
      changes.length ||
      missing.length ||
      nav.length ||
      treeChanged ||
      previous.title !== siteTitle
    ) {
      await stage.promote([...retired], checkCancel);
      checkCancel();
      db.publishSiteDelta(
        siteId,
        previous.revision,
        siteTitle,
        changes,
        missing.map((p) => p.id),
        (id) =>
          JSON.parse(
            readFileSync(path.join(stage.dir, `${id}.chunks.json`), "utf8"),
          ),
        checkCancel,
        nav,
        treeChanged ? tree : undefined,
      );
      if (lazyRegistrations.length)
        db.registerSiteAssets(siteId, lazyRegistrations);
      if (useLazyAssets) {
        const liveStored = new Set<string>();
        for (const page of db.siteSnapshot(siteId).pages) {
          if (!page.inputs) continue;
          const inputs: PageInputs = JSON.parse(page.inputs);
          for (const asset of Object.values(inputs.assets)) {
            if (asset.lazy) liveStored.add(asset.stored);
          }
        }
        db.pruneSiteAssets(siteId, liveStored);
      }
    }
    return siteId;
  } finally {
    await stage.finish();
  }
}
