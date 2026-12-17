/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { SidebarItem } from "./sidebarMerge";
import type { NavEntry } from "./siteNavigation";

export interface SphinxNavData {
  main?: SidebarItem[];
  side?: SidebarItem[];
  landing?: SidebarItem[];
}

type ResolveLink = (href: string) => { relative: string; fragment: string } | null;

const NON_CONTENT_NAV_RE = /(?:^|\/)(?:genindex|search|py-modindex|modindex)(?:\.html|\/index\.html)?$/i;

function readToctreeList(items: Element[], resolve: ResolveLink): SidebarItem[] {
  const roots: SidebarItem[] = [];
  const byLi = new Map<Element, SidebarItem>();
  const captions = new Map<Element, SidebarItem>();
  const itemSet = new Set(items);
  for (const li of items) {
    const parentLi = li.parentElement?.closest("li[class*=toctree-l]");
    const parentInRegion = parentLi && itemSet.has(parentLi) ? parentLi : null;
    const anchor = li.querySelector("a[href]");
    const ownAnchor = anchor && (!anchor.closest("li") || anchor.closest("li") === li) ? anchor : null;
    const ref = ownAnchor ? resolve(ownAnchor.getAttribute("href")!) : null;
    const title = (
      ownAnchor?.textContent ??
      Array.from(li.childNodes).filter((n) => !["UL", "OL"].includes(n.nodeName.toUpperCase())).map((n) => n.textContent).join(" ")
    ).replace(/\s+/g, " ").trim();
    if (!title) continue;
    const item: SidebarItem = { title, ...(ref ? { path: ref.relative, ...(ref.fragment ? { fragment: ref.fragment } : {}) } : {}) };
    byLi.set(li, item);
    if (parentInRegion && byLi.has(parentInRegion)) {
      const p = byLi.get(parentInRegion)!;
      (p.children ??= []).push(item);
      continue;
    }
    const caption = !parentInRegion ? li.parentElement?.previousElementSibling : null;
    if (caption?.matches('.caption, [role="heading"]') && caption.textContent?.trim()) {
      let group = captions.get(caption);
      if (!group) {
        group = { title: caption.textContent.replace(/\s+/g, " ").trim(), children: [] };
        captions.set(caption, group);
        roots.push(group);
      }
      (group.children ??= []).push(item);
      continue;
    }
    roots.push(item);
  }
  return roots;
}

function pruneSideTree(items: SidebarItem[], activePath: string): SidebarItem[] {
  const hasActive = (n: SidebarItem): boolean => n.path === activePath || Boolean(n.children?.some(hasActive));
  const out: SidebarItem[] = [];
  for (const item of items) {
    if (hasActive(item)) out.push({ ...item, ...(item.children?.length ? { children: item.children } : {}) });
    else if (item.path && item.children?.length) out.push({ title: item.title, path: item.path, ...(item.fragment ? { fragment: item.fragment } : {}) });
  }
  return out;
}

export function extractSphinxPageNav(doc: Document, pagePath: string, resolve: ResolveLink, isEntryPage: boolean): SphinxNavData | null {
  const mainItems: Element[] = [];
  for (const el of doc.querySelectorAll("[role='main'] li[class*=toctree-l], main li[class*=toctree-l]")) {
    if (el.closest(".localtoc")) continue;
    const li = el.closest("li") ?? el;
    if (!mainItems.includes(li)) mainItems.push(li);
  }
  const main = readToctreeList(mainItems, resolve);

  const seenMain = new Set<string>();
  const markPaths = (list: SidebarItem[]) => {
    for (const item of list) {
      if (item.path && !item.fragment) seenMain.add(item.path);
      if (item.children) markPaths(item.children);
    }
  };
  markPaths(main);

  for (const row of doc.querySelectorAll("[role='main'] table.autosummary tr, main table.autosummary tr")) {
    const anchor = row.querySelector("td a[href], a[href]");
    const ref = anchor ? resolve(anchor.getAttribute("href")!) : null;
    const title = anchor?.textContent?.replace(/\s+/g, " ").trim();
    if (!ref || ref.fragment || ref.relative === pagePath || !title || seenMain.has(ref.relative) || NON_CONTENT_NAV_RE.test(ref.relative)) continue;
    seenMain.add(ref.relative);
    main.push({ title, path: ref.relative });
  }

  const sideRegions = new Map<Element, Element[]>();
  for (const el of doc.querySelectorAll("nav li[class*=toctree-l], [role='navigation'] li[class*=toctree-l], aside li[class*=toctree-l], .sphinxsidebar li[class*=toctree-l]")) {
    if (el.closest("[role='main'], main, .bd-toc-nav, .page-toc, .localtoc, [role='doc-toc']")) continue;
    const li = el.closest("li") ?? el;
    const region = li.closest("nav, [role='navigation'], aside, .sphinxsidebar") ?? li.parentElement!;
    const group = sideRegions.get(region) ?? [];
    if (!group.includes(li)) group.push(li);
    sideRegions.set(region, group);
  }
  let bestSide: Element[] = [];
  for (const items of sideRegions.values()) if (items.length > bestSide.length) bestSide = items;
  const rawSide = bestSide.length ? readToctreeList(bestSide, resolve) : [];
  const isHub = isEntryPage || main.length > 0 || pagePath.endsWith("/index.html") || pagePath === "contents.html";
  const side = rawSide.length ? (isHub ? rawSide : pruneSideTree(rawSide, pagePath)) : [];

  let landing: SidebarItem[] | undefined;
  if (isEntryPage && !main.length && !side.length) {
    const seen = new Set<string>([pagePath]);
    const collected: SidebarItem[] = [];
    for (const a of doc.querySelectorAll("nav a[href], [role='navigation'] a[href], aside a[href], .sphinxsidebar a[href], [role='main'] a[href], main a[href]")) {
      if (a.closest(".headerlink, .viewcode-link, .sourcelink, .bd-toc-nav, .page-toc")) continue;
      const href = a.getAttribute("href");
      const ref = href && !href.startsWith("#") ? resolve(href) : null;
      const title = a.textContent?.replace(/\s+/g, " ").trim();
      if (!ref || ref.fragment || ref.relative === pagePath || !title || title.length > 140 || seen.has(ref.relative) || NON_CONTENT_NAV_RE.test(ref.relative)) continue;
      seen.add(ref.relative);
      collected.push({ title, path: ref.relative });
    }
    if (collected.length) landing = collected;
  }

  if (!main.length && !side.length && !landing?.length) return null;
  return { ...(main.length ? { main } : {}), ...(side.length ? { side } : {}), ...(landing?.length ? { landing } : {}) };
}

interface TreeNode {
  title: string;
  path: string | null;
  fragment: string;
  children: TreeNode[];
}

export class SphinxNavigation {
  private readonly pages = new Map<string, string>();
  private readonly pageData = new Map<string, SphinxNavData | null>();

  constructor(private readonly baseTree: NavEntry[], private readonly entryPath: string) {}

  add(path: string, title: string, data?: SphinxNavData | null) {
    this.pages.set(path, title);
    this.pageData.set(path, data ?? null);
  }

  entries(): NavEntry[] {
    const hasRealTree = this.baseTree.some((e) => e.title !== null);
    const roots: TreeNode[] = [];
    const nodesByPath = new Map<string, TreeNode[]>();
    const covered = new Set<string>();
    const register = (node: TreeNode) => {
      if (!node.path) return;
      (nodesByPath.get(node.path) ?? (nodesByPath.set(node.path, []), nodesByPath.get(node.path)!)).push(node);
      if (!node.fragment) covered.add(node.path);
    };

    if (hasRealTree) {
      const built = new Map<number, TreeNode>();
      for (const e of this.baseTree) {
        if (e.title === null) continue;
        const node: TreeNode = { title: e.title, path: e.path && this.pages.has(e.path) ? e.path : null, fragment: e.fragment, children: [] };
        built.set(e.key, node);
        (e.parent !== null ? built.get(e.parent)?.children : undefined)?.push(node) ?? roots.push(node);
        register(node);
      }
    } else {
      const home: TreeNode = { title: "首页", path: this.pages.has(this.entryPath) ? this.entryPath : null, fragment: "", children: [] };
      roots.push(home);
      register(home);
    }

    const filterValid = (items: SidebarItem[]): SidebarItem[] =>
      items.flatMap((item) => {
        const validPath = item.path && this.pages.has(item.path) ? item.path : undefined;
        const children = item.children ? filterValid(item.children) : undefined;
        if (!validPath && !children?.length) return [];
        return [{ title: item.title, ...(validPath ? { path: validPath, ...(item.fragment ? { fragment: item.fragment } : {}) } : {}), ...(children?.length ? { children } : {}) }];
      });

    const graft = (target: TreeNode[], ancestors: Set<string>, items: SidebarItem[]): boolean => {
      let changed = false;
      for (const item of items) {
        if (item.path && !item.fragment && ancestors.has(item.path)) continue;
        const match = target.find((c) => (item.path && c.path === item.path && c.fragment === (item.fragment ?? "")) || (!item.path && c.path === null && c.title === item.title));
        if (match) {
          if (item.children?.length) {
            const nextAnc = new Set(ancestors);
            if (match.path && !match.fragment) nextAnc.add(match.path);
            if (graft(match.children, nextAnc, item.children)) changed = true;
          }
          continue;
        }
        if (item.path && !item.fragment && covered.has(item.path)) {
          const existing = nodesByPath.get(item.path)?.[0];
          if (existing && item.children?.length) {
            const nextAnc = new Set(ancestors);
            nextAnc.add(item.path);
            if (graft(existing.children, nextAnc, item.children)) changed = true;
          }
          continue;
        }
        const node: TreeNode = { title: item.title, path: item.path ?? null, fragment: item.fragment ?? "", children: [] };
        target.push(node);
        register(node);
        changed = true;
        if (item.children?.length) {
          const nextAnc = new Set(ancestors);
          if (node.path && !node.fragment) nextAnc.add(node.path);
          graft(node.children, nextAnc, item.children);
        }
      }
      return changed;
    };

    if (!hasRealTree) {
      const seed = this.pageData.get("contents.html")?.main?.length ? this.pageData.get("contents.html")!.main! : this.pageData.get(this.entryPath)?.landing;
      if (seed?.length) graft(roots, new Set([this.entryPath]), filterValid(seed));
    }

    const rootLevelPaths = new Set(roots.map((r) => r.path).filter(Boolean));
    for (let pass = 0; pass < 4; pass++) {
      let progressed = false;
      for (const [pagePath, raw] of this.pageData) {
        if (!raw) continue;
        if (raw.main?.length && pagePath !== this.entryPath && !(!hasRealTree && pagePath === "contents.html")) {
          const host = nodesByPath.get(pagePath)?.[0];
          if (host && graft(host.children, new Set([pagePath]), filterValid(raw.main))) progressed = true;
        }
        if (raw.side?.length) {
          const cleaned = filterValid(raw.side);
          let matched = false;
          for (const item of cleaned) {
            const existing = item.path && !item.fragment ? nodesByPath.get(item.path)?.[0] : undefined;
            if (existing) {
              matched = true;
              if (item.children?.length && graft(existing.children, new Set([item.path!]), item.children)) progressed = true;
            }
          }
          if (!matched && pagePath !== this.entryPath) {
            const host = nodesByPath.get(pagePath)?.[0];
            const folder = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/") + 1) : "";
            if (host && folder && cleaned.some((s) => s.path?.startsWith(folder) && !rootLevelPaths.has(s.path))) {
              if (graft(host.children, new Set([pagePath]), cleaned)) progressed = true;
            }
          }
        }
      }
      if (!progressed) break;
    }

    interface FolderBranch { title: string; path?: string; children: Map<string, FolderBranch> }
    const fallback = new Map<string, FolderBranch>();
    for (const [p, title] of this.pages) {
      if (covered.has(p)) continue;
      let siblings = fallback, branch: FolderBranch | undefined;
      for (const part of p.split("/")) {
        branch = siblings.get(part) ?? (siblings.set(part, { title: part, children: new Map() }), siblings.get(part)!);
        siblings = branch.children;
      }
      if (branch) { branch.path = p; branch.title = title; }
    }
    const toNodes = (siblings: Map<string, FolderBranch>): TreeNode[] => {
      const counts = new Map<string, number>();
      for (const b of siblings.values()) if (b.path) counts.set(b.title, (counts.get(b.title) ?? 0) + 1);
      return [...siblings].map(([part, b]) => ({
        title: b.path && (counts.get(b.title) ?? 0) > 1 ? part.replace(/(?:\/index)?\.html$/i, "") || b.title : b.title,
        path: b.path ?? null,
        fragment: "",
        children: toNodes(b.children),
      }));
    };
    roots.push(...toNodes(fallback));

    const entries: NavEntry[] = [];
    const flatten = (nodes: TreeNode[], parent: number | null) => {
      for (const n of nodes) {
        const key = entries.length;
        entries.push({ key, parent, title: n.title, path: n.path, fragment: n.fragment });
        flatten(n.children, key);
        if (!n.path && entries.length === key + 1) entries.pop();
      }
    };
    flatten(roots, null);
    return entries;
  }
}
