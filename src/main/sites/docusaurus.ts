import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";
import profile from "./docusaurus.json";
import {
  resolveSiteRef,
  type Resource,
  type SiteRenderFn,
  type SiteSource,
} from "./siteSource";
import { readSitemapUrls } from "./siteSitemap";

function splitSelectors(selector: string) {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

/** Try comma-separated body selectors in priority order rather than DOM order. */
export function selectProfileBody(doc: Document, selector: string) {
  for (const part of splitSelectors(selector)) {
    const el = doc.querySelector(part);
    if (el) return el;
  }
  return null;
}

export function docusaurusScope(doc: Document) {
  const meta = (name: string) =>
    doc
      .querySelector(`meta[name="docusaurus_${name}"]`)
      ?.getAttribute("content")
      ?.trim();
  const locale = meta("locale") || doc.documentElement.getAttribute("lang");
  const tag =
    meta("tag") ||
    doc
      .querySelector('meta[name="docsearch:docusaurus_tag"]')
      ?.getAttribute("content")
      ?.trim();
  return doc.querySelector(profile.marker) && locale && tag?.startsWith("docs-")
    ? JSON.stringify([locale, tag, meta("version") ?? null])
    : null;
}

function docLocale(doc: Document) {
  return (
    doc
      .querySelector('meta[name="docusaurus_locale"]')
      ?.getAttribute("content")
      ?.trim() ||
    doc.documentElement.getAttribute("lang")?.trim() ||
    null
  );
}

// Page identity is independent of the static host's clean-URL / index.html convention.
const pageKey = (p: string) =>
  p.replace(/\/index\.html$/, "").replace(/\/$/, "") || "index.html";
const missingFile = (e: unknown) =>
  ["ENOENT", "ENOTDIR", "EISDIR"].includes(
    (e as NodeJS.ErrnoException).code ?? "",
  );
const nonDocPath =
  /(?:^|\/)(?:blog|search|tags|showcase|community|technical-story|versions|changelog)(?:\/|$)/i;
const assetLikePath =
  /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|pdf|zip|tar|gz|css|js|json|xml|txt)$/i;

function stampUrl(stamp?: string) {
  if (!stamp) return null;
  try {
    const parsed = JSON.parse(stamp);
    return typeof parsed?.[0] === "string" ? parsed[0] : null;
  } catch {
    return null;
  }
}

function parseSameSiteUrl(
  href: string,
  base: URL,
  origin: URL,
  canonicalOrigin: string | null,
) {
  // Some sites publish canonical/sitemap URLs on the bare domain and serve the
  // same path on www. Only translate the metadata into a path; never fetch that host.
  try {
    const url = new URL(href, base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    if (
      url.origin !== origin.origin &&
      canonicalOrigin &&
      url.origin === canonicalOrigin &&
      url.protocol === origin.protocol &&
      url.host.replace(/^www\./, "") === origin.host.replace(/^www\./, "")
    )
      url.host = origin.host;
    return url;
  } catch {
    return null;
  }
}

function folderOfPath(pathname: string, allPathnames: Set<string>) {
  let clean = pathname;
  if (/\/index\.html?$/i.test(clean))
    clean = clean.replace(/\/index\.html?$/i, "/");
  else if (/[^/]+\.html?$/i.test(clean))
    clean = clean.replace(/[^/]+\.html?$/i, "");
  if (clean.endsWith("/")) return clean;
  if (
    [...allPathnames].some(
      (other) => other !== clean && other.startsWith(`${clean}/`),
    )
  )
    return `${clean}/`;
  return clean.slice(0, clean.lastIndexOf("/") + 1) || "/";
}

function commonDir(dirs: string[]) {
  const split = (d: string) => d.split("/").filter(Boolean);
  const common = split(dirs[0]);
  for (const dir of dirs.slice(1)) {
    const parts = split(dir);
    let i = 0;
    while (i < common.length && i < parts.length && common[i] === parts[i]) i++;
    common.length = i;
  }
  return "/" + (common.length ? `${common.join("/")}/` : "");
}

function switcherAlternatives(
  doc: Document,
  entryUrl: URL,
  canonicalOrigin: string | null,
) {
  const locale = docLocale(doc);
  const entryNoSlash = entryUrl.pathname
    .replace(/\/index\.html$/i, "")
    .replace(/\/$/, "");
  const excludedEls = new Set<Element>();
  const linkInfo = new Map<
    Element,
    { url: URL; key: string; lang: string | null }
  >();
  for (const el of doc.querySelectorAll(profile.switcher)) {
    const href = el.getAttribute("href");
    if (!href || href === "#") continue;
    const url = parseSameSiteUrl(href, entryUrl, entryUrl, canonicalOrigin);
    if (!url || url.origin !== entryUrl.origin) continue;
    const key = url.pathname.replace(/\/index\.html$/i, "").replace(/\/$/, "");
    linkInfo.set(el, {
      url,
      key,
      lang: el.getAttribute("lang")?.trim() || null,
    });
  }
  const entrySlug = entryNoSlash.split("/").filter(Boolean).pop() ?? "";
  for (const [el, info] of linkInfo) {
    if (info.key === entryNoSlash) continue;
    if (
      info.lang &&
      (!locale || info.lang.toLowerCase() !== locale.toLowerCase())
    ) {
      excludedEls.add(el);
      continue;
    }
    if (entrySlug && info.key.endsWith(`/${entrySlug}`)) {
      excludedEls.add(el);
    }
  }
  return { excludedEls, linkInfo, locale };
}

function excludedVersionPrefixes(
  doc: Document,
  rebasedRoot: URL,
  entryUrl: URL,
  canonicalOrigin: string | null,
) {
  const ref = (href: string) => {
    const url = parseSameSiteUrl(
      href,
      rebasedRoot,
      rebasedRoot,
      canonicalOrigin,
    );
    if (!url) return null;
    if (url.pathname + "/" === rebasedRoot.pathname)
      url.pathname = rebasedRoot.pathname;
    return resolveSiteRef(rebasedRoot, "index.html", url.href);
  };
  const entryTarget = ref(entryUrl.href);
  const entryKey = entryTarget ? pageKey(entryTarget.relative) : "index.html";
  const locale = docLocale(doc);
  const prefixes = new Set<string>();
  const addPrefix = (prefix: string) => {
    const clean = prefix.replace(/^\/+/, "");
    if (clean && clean !== "/")
      prefixes.add(clean.endsWith("/") ? clean : `${clean}/`);
  };
  const inScopeLinks = new Map<Element, { key: string; lang: string | null }>();
  for (const el of doc.querySelectorAll(profile.switcher)) {
    const href = el.getAttribute("href");
    if (!href || href === "#") continue;
    const target = ref(href);
    if (!target) continue;
    inScopeLinks.set(el, {
      key: pageKey(target.relative),
      lang: el.getAttribute("lang")?.trim() || null,
    });
  }
  for (const [el, info] of inScopeLinks) {
    if (info.key === entryKey) continue;
    if (
      info.lang &&
      (!locale || info.lang.toLowerCase() !== locale.toLowerCase())
    ) {
      const prefix =
        entryKey !== "index.html" && info.key.endsWith(`/${entryKey}`)
          ? info.key.slice(0, info.key.length - entryKey.length)
          : `${info.key.split("/")[0]}/`;
      addPrefix(prefix);
      continue;
    }
    if (entryKey !== "index.html" && info.key.endsWith(`/${entryKey}`)) {
      addPrefix(info.key.slice(0, info.key.length - entryKey.length));
      continue;
    }
    if (
      entryKey === "index.html" &&
      info.key !== "index.html" &&
      !info.key.includes("/")
    ) {
      const menu = el.closest("ul.dropdown__menu");
      if (!menu) continue;
      const siblings = [...menu.querySelectorAll("a[href]")]
        .map((node) => inScopeLinks.get(node))
        .filter((item): item is { key: string; lang: string | null } =>
          Boolean(item),
        );
      const hasCurrent = siblings.some((item) => item.key === "index.html");
      const allVersionOrLocale = siblings
        .filter((item) => item.key !== "index.html")
        .every(
          (item) =>
            !item.key.includes("/") &&
            (Boolean(item.lang) ||
              /^(?:next|latest|canary|v?\d+(?:\.\d+)*|[a-z]{2}(?:-[a-z]{2,4})?)$/i.test(
                item.key,
              )),
        );
      if (hasCurrent && allVersionOrLocale) addPrefix(info.key);
    }
  }
  return prefixes;
}

const outOfScope = (e: unknown) =>
  (e as NodeJS.ErrnoException)?.code === "ERR_OUT_OF_SCOPE";

async function readRoute(
  src: SiteSource,
  remote: boolean,
  key: string,
  route: string,
  previous?: string,
) {
  if (remote) {
    try {
      return await src.read(route, previous);
    } catch (e) {
      if (
        (!missingFile(e) && !(outOfScope(e) && !route.endsWith("/"))) ||
        route === "" ||
        route === "index.html" ||
        route.endsWith(".html")
      )
        throw e;
      const alt = route.endsWith("/") ? route.slice(0, -1) : `${route}/`;
      if (!alt) throw e;
      return src.read(alt, previous);
    }
  }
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

export async function readDocusaurus(
  source: SiteSource,
  home: Document,
  homeResource?: Resource,
  checkCancel?: () => void,
  renderPage?: SiteRenderFn,
) {
  const remote = /^https?:\/\//i.test(source.root);
  const initialCanonical = home
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href");
  if (!remote && !initialCanonical)
    throw new Error(
      "本地 Docusaurus 首页缺少 canonical，无法确定 sitemap 范围",
    );
  const initialRoot = new URL(remote ? source.root : initialCanonical!);
  if (
    !["http:", "https:"].includes(initialRoot.protocol) ||
    initialRoot.username ||
    initialRoot.password
  )
    throw new Error("Docusaurus 文档地址无效");
  const initialCanonOrigin = initialCanonical
    ? new URL(initialCanonical, initialRoot).origin
    : null;

  const entryFromDom = async (doc: Document, baseRes?: Resource) => {
    const baseEntryUrl = new URL(stampUrl(baseRes?.stamp) ?? initialRoot.href);
    const { excludedEls } = switcherAlternatives(
      doc,
      baseEntryUrl,
      initialCanonOrigin,
    );
    const seen = new Set<string>();
    const candidates: { route: string; score: number }[] = [];
    for (const anchor of doc.querySelectorAll(
      "main a[href], article a[href], .navbar a[href], nav a[href]",
    )) {
      if (excludedEls.has(anchor)) continue;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) continue;
      const targetUrl = parseSameSiteUrl(
        href,
        baseEntryUrl,
        initialRoot,
        initialCanonOrigin,
      );
      const resolved = targetUrl
        ? resolveSiteRef(initialRoot, "index.html", targetUrl.href)
        : source.resolve("index.html", href);
      if (!resolved) continue;
      const key = pageKey(resolved.relative);
      if (
        !key ||
        key === "index.html" ||
        nonDocPath.test(key) ||
        assetLikePath.test(key) ||
        seen.has(key)
      )
        continue;
      seen.add(key);
      const inMain = Boolean(anchor.closest("main, article"));
      const hasDocs = /(?:^|\/)docs(?:\/|$)/i.test(key);
      candidates.push({
        route: resolved.relative,
        score: (inMain ? 10 : 0) + (hasDocs ? 5 : 0),
      });
    }
    candidates.sort((a, b) => b.score - a.score);
    let lastError: unknown = null;
    const matches = await Promise.all(
      candidates.slice(0, 6).map(async (cand) => {
        checkCancel?.();
        let res: Resource;
        try {
          res = await readRoute(
            source,
            remote,
            pageKey(cand.route),
            cand.route,
          );
        } catch (error) {
          if (
            missingFile(error) ||
            (error as NodeJS.ErrnoException)?.code === "ERR_OUT_OF_SCOPE" ||
            (error instanceof Error &&
              /超出文档站来源或路径范围/.test(error.message))
          )
            return null;
          lastError = error;
          return null;
        }
        if (!res.bytes) return null;
        const candidateDoc = parseHTML(res.bytes.toString("utf8")).document;
        return docusaurusScope(candidateDoc) &&
          selectProfileBody(candidateDoc, profile.body)
          ? { doc: candidateDoc, res, landing: doc }
          : null;
      }),
    );
    const match = matches.find(Boolean) ?? null;
    if (match) return match;
    checkCancel?.();
    if (lastError) throw lastError;
    return null;
  };

  let entryDoc = home;
  let entryResource = homeResource;
  let landingDoc: Document | null = null;
  if (
    !docusaurusScope(entryDoc) ||
    !selectProfileBody(entryDoc, profile.body)
  ) {
    let hit = await entryFromDom(home, homeResource);
    if (!hit && remote && renderPage) {
      checkCancel?.();
      const targetHref = stampUrl(homeResource?.stamp) ?? initialRoot.href;
      const rendered = await renderPage({
        url: targetHref,
        scopeOrigin: initialRoot.origin,
        readySelector: `${profile.body}, ${profile.sidebar}, main a[href]`,
        expandSelector: ".menu__link--sublist",
      });
      const renderedDoc = parseHTML(rendered.html).document;
      const buf = Buffer.from(rendered.html, "utf8");
      const renderedRes: Resource = {
        bytes: buf,
        stamp: JSON.stringify([
          rendered.finalUrl,
          "browser",
          createHash("sha256").update(buf).digest("hex"),
        ]),
      };
      if (
        docusaurusScope(renderedDoc) &&
        selectProfileBody(renderedDoc, profile.body)
      ) {
        entryDoc = renderedDoc;
        entryResource = renderedRes;
      } else {
        hit = await entryFromDom(renderedDoc, renderedRes);
        if (hit) {
          landingDoc = hit.landing;
          entryDoc = hit.doc;
          entryResource = hit.res;
        }
      }
    } else if (hit) {
      landingDoc = hit.landing;
      entryDoc = hit.doc;
      entryResource = hit.res;
    }
    if (
      !docusaurusScope(entryDoc) ||
      !selectProfileBody(entryDoc, profile.body)
    )
      throw new Error("请选择包含正文和语言、版本标记的 Docusaurus 文档首页");
  }

  const scope = docusaurusScope(entryDoc)!;
  const canonical =
    entryDoc.querySelector('link[rel="canonical"]')?.getAttribute("href") ??
    initialCanonical;
  if (!remote && !canonical)
    throw new Error(
      "本地 Docusaurus 首页缺少 canonical，无法确定 sitemap 范围",
    );
  const canonicalOrigin = canonical
    ? new URL(canonical, initialRoot).origin
    : initialCanonOrigin;
  const entryUrl = new URL(
    remote ? (stampUrl(entryResource?.stamp) ?? source.root) : canonical!,
  );
  const sidebarUrls: URL[] = [];
  for (const anchor of entryDoc.querySelectorAll(
    `${profile.sidebar} a[href]`,
  )) {
    const href = anchor.getAttribute("href");
    if (!href || href === "#" || anchor.getAttribute("role") === "button")
      continue;
    const url = parseSameSiteUrl(href, entryUrl, entryUrl, canonicalOrigin);
    if (url && url.origin === entryUrl.origin) sidebarUrls.push(url);
  }
  const allSidebarPaths = new Set([
    entryUrl.pathname,
    ...sidebarUrls.map((u) => u.pathname),
  ]);
  const entryDir = folderOfPath(entryUrl.pathname, allSidebarPaths);
  const preFetched = new Map<string, Resource>();
  let sidebarRoot = entryDir;
  const offBranchSidebarUrls = sidebarUrls.filter(
    (u) => !folderOfPath(u.pathname, allSidebarPaths).startsWith(entryDir),
  );
  if (offBranchSidebarUrls.length > 0 && (!remote || !source.rebase)) {
    sidebarRoot = commonDir(
      [...allSidebarPaths].map((p) => folderOfPath(p, allSidebarPaths)),
    );
  } else if (offBranchSidebarUrls.length > 0 && remote && source.rebase) {
    // Only widen beyond the entry directory when off-branch sidebar links point to pages in the same docs scope.
    const verifiedPaths = [entryDir];
    const byBranch = new Map<string, URL>();
    for (const url of offBranchSidebarUrls) {
      const folder = folderOfPath(url.pathname, allSidebarPaths);
      if (!byBranch.has(folder)) byBranch.set(folder, url);
    }
    await Promise.all(
      [...byBranch.entries()].slice(0, 8).map(async ([folder, url]) => {
        checkCancel?.();
        const candRoot = commonDir([entryDir, folder]);
        const probeSource = source.rebase!(candRoot);
        const rel = resolveSiteRef(
          new URL(probeSource.root),
          "index.html",
          url.href,
        );
        if (!rel) return;
        try {
          const res = await probeSource.read(rel.relative);
          if (!res.bytes) return;
          const doc = parseHTML(res.bytes.toString("utf8")).document;
          if (
            docusaurusScope(doc) === scope &&
            selectProfileBody(doc, profile.body)
          ) {
            const finalHref = stampUrl(res.stamp) ?? url.href;
            preFetched.set(new URL(finalHref).pathname, res);
            verifiedPaths.push(folder);
          }
        } catch {
          checkCancel?.();
        }
      }),
    );
    sidebarRoot = commonDir(verifiedPaths);
  }
  const { excludedEls } = switcherAlternatives(
    entryDoc,
    entryUrl,
    canonicalOrigin,
  );
  let docsRootPath = sidebarRoot;

  if (remote && source.rebase) {
    const ancestorCandidates = new Map<string, URL>();
    const navSelector = (container: Document) =>
      container === landingDoc
        ? container.querySelectorAll("nav a[href], main a[href]")
        : container.querySelectorAll("nav a[href]");
    const candDocs = landingDoc ? [entryDoc, landingDoc] : [entryDoc];
    for (const container of candDocs) {
      for (const anchor of navSelector(container)) {
        if (excludedEls.has(anchor) || anchor.closest(profile.sidebar))
          continue;
        const href = anchor.getAttribute("href");
        if (!href || href.startsWith("#")) continue;
        const url = parseSameSiteUrl(href, entryUrl, entryUrl, canonicalOrigin);
        if (!url || url.origin !== entryUrl.origin) continue;
        url.hash = "";
        url.search = "";
        if (
          url.pathname === "/" ||
          url.pathname.startsWith(sidebarRoot) ||
          nonDocPath.test(url.pathname) ||
          assetLikePath.test(url.pathname)
        )
          continue;
        const candFolder = folderOfPath(
          url.pathname,
          new Set([url.pathname, sidebarRoot]),
        );
        const anc = commonDir([sidebarRoot, candFolder]);
        if (
          anc !== sidebarRoot &&
          sidebarRoot.startsWith(anc) &&
          !ancestorCandidates.has(anc)
        ) {
          ancestorCandidates.set(anc, url);
        }
      }
    }
    const probeAncestor = async (anc: string, url: URL) => {
      checkCancel?.();
      const probeSource = source.rebase!(anc);
      const rel = resolveSiteRef(
        new URL(probeSource.root),
        "index.html",
        url.href,
      );
      if (!rel) return null;
      try {
        const res = await probeSource.read(rel.relative);
        if (!res.bytes) return null;
        const doc = parseHTML(res.bytes.toString("utf8")).document;
        if (
          docusaurusScope(doc) === scope &&
          selectProfileBody(doc, profile.body)
        ) {
          const finalHref = stampUrl(res.stamp) ?? url.href;
          return { anc, pathname: new URL(finalHref).pathname, res };
        }
      } catch {
        checkCancel?.();
      }
      return null;
    };
    const nonRootAncestors = [...ancestorCandidates.keys()]
      .filter((anc) => anc !== "/")
      .sort((a, b) => a.length - b.length);
    const matches = await Promise.all(
      nonRootAncestors.map((anc) =>
        probeAncestor(anc, ancestorCandidates.get(anc)!),
      ),
    );
    const firstMatch = matches.find(Boolean);
    if (firstMatch) {
      docsRootPath = firstMatch.anc;
      preFetched.set(firstMatch.pathname, firstMatch.res);
    } else {
      const rootCand = ancestorCandidates.get("/");
      if (
        docsRootPath !== "/" &&
        rootCand &&
        !rootCand.pathname.startsWith(docsRootPath)
      ) {
        const rootMatch = await probeAncestor("/", rootCand);
        if (rootMatch) {
          docsRootPath = rootMatch.anc;
          preFetched.set(rootMatch.pathname, rootMatch.res);
        }
      }
    }
  }

  const effectiveSource =
    remote && source.rebase && docsRootPath !== initialRoot.pathname
      ? source.rebase(docsRootPath)
      : source;
  const root = new URL(remote ? effectiveSource.root : initialCanonical!);
  root.pathname = root.pathname
    .replace(/\/index\.html$/, "/")
    .replace(/\/?$/, "/");

  function pageUrl(base: string, href: string) {
    try {
      const url = new URL(
        href,
        new URL(base.split("/").map(encodeURIComponent).join("/"), root),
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
  function ref(base: string, href: string) {
    try {
      const url = parseSameSiteUrl(
        href,
        new URL(base.split("/").map(encodeURIComponent).join("/"), root),
        root,
        canonicalOrigin,
      );
      if (!url) return null;
      if (url.pathname + "/" === root.pathname) url.pathname = root.pathname;
      return resolveSiteRef(root, base, url.href);
    } catch {
      return null;
    }
  }

  const entryRef = ref("index.html", entryUrl.href);
  const entryBasePath = entryRef?.relative || "index.html";
  const entryPath = pageKey(entryBasePath);
  if (entryResource)
    entryResource = { ...entryResource, basePath: entryBasePath };
  const cachedByKey = new Map<string, Resource>();
  for (const [pathname, res] of preFetched) {
    const resolved = ref("index.html", new URL(pathname, root).href);
    if (!resolved) continue;
    const key = pageKey(resolved.relative);
    if (key !== entryPath) {
      cachedByKey.set(key, { ...res, basePath: resolved.relative });
    }
  }

  const excludedPrefixes = excludedVersionPrefixes(
    entryDoc,
    root,
    entryUrl,
    canonicalOrigin,
  );
  const isExcluded = (key: string) =>
    [...excludedPrefixes].some(
      (prefix) => key === prefix.slice(0, -1) || key.startsWith(prefix),
    );

  const routes = new Map<string, string>();
  const addSitemapLoc = (raw: string) => {
    const target = ref("index.html", raw);
    if (!target) return;
    const key = pageKey(target.relative);
    if (isExcluded(key) || assetLikePath.test(key)) return;
    routes.set(
      key,
      new URL(raw).pathname.endsWith("/")
        ? target.relative.replace(/index\.html$/, "")
        : target.relative,
    );
  };
  try {
    for (const raw of await readSitemapUrls(effectiveSource, checkCancel)) {
      addSitemapLoc(raw);
    }
    if (!routes.has(entryPath))
      throw new Error("Docusaurus sitemap 未列出所选文档首页，无法确认范围");
  } catch (error) {
    const missingSitemap =
      (error as NodeJS.ErrnoException)?.code === "ENOENT" ||
      (error instanceof Error &&
        /找不到 Docusaurus sitemap\.xml/.test(error.message));
    if (!missingSitemap || !remote || !renderPage) throw error;
    checkCancel?.();
    const rendered = await renderPage({
      url: entryUrl.href,
      scopeOrigin: root.origin,
      scopePrefix: root.pathname,
      readySelector: `${profile.sidebar}, ${profile.body}`,
      expandSelector: ".menu__link--sublist",
    });
    const renderedDoc = parseHTML(rendered.html).document;
    routes.set(entryPath, entryBasePath);
    for (const anchor of renderedDoc.querySelectorAll(
      `${profile.sidebar} a[href], ${profile.next}, nav a[href]`,
    )) {
      if (anchor.closest("ul.dropdown__menu") && excludedEls.has(anchor))
        continue;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) continue;
      const targetUrl = pageUrl(entryBasePath, href);
      if (targetUrl) addSitemapLoc(targetUrl.href);
    }
  }
  const paths = new Set([entryPath, ...routes.keys()]);
  async function readPage(key: string, previous?: string) {
    const cached = cachedByKey.get(key);
    if (cached && (!previous || previous !== cached.stamp)) {
      cachedByKey.delete(key);
      return cached;
    }
    if (cached && previous === cached.stamp) {
      cachedByKey.delete(key);
      return { stamp: previous };
    }
    const route = routes.get(key) ?? key;
    return readRoute(effectiveSource, remote, key, route, previous);
  }
  return {
    profile,
    scope,
    source: effectiveSource,
    entry: entryResource,
    entryPath,
    paths,
    isExcluded,
    readPage,
    resolve: ref,
    pageUrl,
    resolvePage(base: string, href: string) {
      const target = ref(base, href);
      return target && { ...target, relative: pageKey(target.relative) };
    },
    async pageExists(key: string) {
      if (remote) {
        const route = routes.get(key) ?? key;
        try {
          if (await effectiveSource.exists(route)) return true;
        } catch (e) {
          if (!outOfScope(e) || route.endsWith("/")) throw e;
        }
        if (route && route !== "index.html" && !route.endsWith(".html")) {
          const alt = route.endsWith("/") ? route.slice(0, -1) : `${route}/`;
          if (alt) {
            try {
              return await effectiveSource.exists(alt);
            } catch (e) {
              if (outOfScope(e)) return false;
              throw e;
            }
          }
        }
        return false;
      }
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
