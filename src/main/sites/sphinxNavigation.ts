import type { SidebarItem } from "./docusaurusNavigation";
import type { NavEntry } from "./siteNavigation";

export interface SphinxNavData {
  main?: SidebarItem[];
  side?: SidebarItem[];
  landing?: SidebarItem[];
}

type ResolveLink = (
  href: string,
) => { relative: string; fragment: string } | null;

const NON_CONTENT_NAV_RE = /(?:^|\/)(?:genindex|search|py-modindex|modindex)(?:\.html|\/index\.html)?$/i;

function readToctreeList(
  items: Element[],
  resolve: ResolveLink,
): SidebarItem[] {
  const roots: SidebarItem[] = [];
  const byLi = new Map<Element, SidebarItem>();
  const captions = new Map<Element, SidebarItem>();
  const itemSet = new Set(items);

  for (const li of items) {
    const parentLi = li.parentElement?.closest("li[class*=toctree-l]");
    const parentInRegion = parentLi && itemSet.has(parentLi) ? parentLi : null;
    const anchor = li.querySelector("a[href]");
    const ownAnchor =
      anchor && (!anchor.closest("li") || anchor.closest("li") === li)
        ? anchor
        : null;
    const ref = ownAnchor ? resolve(ownAnchor.getAttribute("href")!) : null;
    const title = (
      ownAnchor?.textContent ??
      Array.from(li.childNodes)
        .filter((n) => !["UL", "OL"].includes(n.nodeName.toUpperCase()))
        .map((n) => n.textContent)
        .join(" ")
    )
      .replace(/\s+/g, " ")
      .trim();
    if (!title) continue;

    const item: SidebarItem = { title };
    if (ref) {
      item.path = ref.relative;
      if (ref.fragment) item.fragment = ref.fragment;
    }

    if (parentInRegion && byLi.has(parentInRegion)) {
      const p = byLi.get(parentInRegion)!;
      p.children ??= [];
      p.children.push(item);
      byLi.set(li, item);
      continue;
    }

    const caption = !parentInRegion && li.parentElement?.previousElementSibling;
    if (
      caption &&
      caption.matches('.caption, [role="heading"]') &&
      caption.textContent?.trim()
    ) {
      let group = captions.get(caption);
      if (!group) {
        group = { title: caption.textContent.replace(/\s+/g, " ").trim(), children: [] };
        captions.set(caption, group);
        roots.push(group);
      }
      group.children ??= [];
      group.children.push(item);
      byLi.set(li, item);
      continue;
    }

    roots.push(item);
    byLi.set(li, item);
  }
  return roots;
}

function pruneSideTree(items: SidebarItem[], activePath: string): SidebarItem[] {
  const containsActive = (node: SidebarItem): boolean =>
    node.path === activePath || Boolean(node.children?.some(containsActive));
  const out: SidebarItem[] = [];
  for (const item of items) {
    const active = containsActive(item);
    if (!active && !item.children?.length) continue;
    if (active) {
      out.push({
        ...item,
        ...(item.children?.length ? { children: item.children } : {}),
      });
    } else if (item.path) {
      out.push({ title: item.title, path: item.path, ...(item.fragment ? { fragment: item.fragment } : {}) });
    }
  }
  return out;
}

export function extractSphinxPageNav(
  doc: Document,
  pagePath: string,
  resolve: ResolveLink,
  isEntryPage: boolean,
): SphinxNavData | null {
  const mainItems: Element[] = [];
  for (const el of doc.querySelectorAll(
    "[role='main'] li[class*=toctree-l], main li[class*=toctree-l]",
  )) {
    if (el.closest(".localtoc")) continue;
    const li = el.closest("li") ?? el;
    if (!mainItems.includes(li)) mainItems.push(li);
  }
  const main = readToctreeList(mainItems, resolve);

  const seenMainPaths = new Set<string>();
  const collectPaths = (list: SidebarItem[]) => {
    for (const item of list) {
      if (item.path && !item.fragment) seenMainPaths.add(item.path);
      if (item.children) collectPaths(item.children);
    }
  };
  collectPaths(main);

  // Extract Sphinx autosummary API tables inside <main> so API reference pages attach under their module section.
  for (const row of doc.querySelectorAll(
    "[role='main'] table.autosummary tr, main table.autosummary tr",
  )) {
    const anchor = row.querySelector("td a[href], a[href]");
    if (!anchor) continue;
    const ref = resolve(anchor.getAttribute("href")!);
    if (!ref || ref.fragment || ref.relative === pagePath) continue;
    if (seenMainPaths.has(ref.relative) || NON_CONTENT_NAV_RE.test(ref.relative)) continue;
    const title = anchor.textContent?.replace(/\s+/g, " ").trim();
    if (!title) continue;
    seenMainPaths.add(ref.relative);
    main.push({ title, path: ref.relative });
  }

  const sideRegions = new Map<Element, Element[]>();
  for (const el of doc.querySelectorAll(
    "nav li[class*=toctree-l], [role='navigation'] li[class*=toctree-l], aside li[class*=toctree-l], .sphinxsidebar li[class*=toctree-l]",
  )) {
    if (
      el.closest("[role='main'], main, .bd-toc-nav, .page-toc, .localtoc, [role='doc-toc']")
    )
      continue;
    const li = el.closest("li") ?? el;
    const region =
      li.closest("nav, [role='navigation'], aside, .sphinxsidebar") ?? li.parentElement!;
    const group = sideRegions.get(region);
    if (group) {
      if (!group.includes(li)) group.push(li);
    } else {
      sideRegions.set(region, [li]);
    }
  }
  let bestSideItems: Element[] = [];
  for (const items of sideRegions.values()) {
    if (items.length > bestSideItems.length) bestSideItems = items;
  }
  const rawSide = bestSideItems.length ? readToctreeList(bestSideItems, resolve) : [];
  const isHub =
    isEntryPage ||
    main.length > 0 ||
    pagePath.endsWith("/index.html") ||
    pagePath === "contents.html";
  const side = rawSide.length ? (isHub ? rawSide : pruneSideTree(rawSide, pagePath)) : [];

  let landing: SidebarItem[] | undefined;
  if (isEntryPage && !main.length && !side.length) {
    const seenLanding = new Set<string>([pagePath]);
    const collected: SidebarItem[] = [];
    for (const anchor of doc.querySelectorAll(
      "nav a[href], [role='navigation'] a[href], aside a[href], .sphinxsidebar a[href], [role='main'] a[href], main a[href]",
    )) {
      if (anchor.closest(".headerlink, .viewcode-link, .sourcelink, .bd-toc-nav, .page-toc"))
        continue;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) continue;
      const ref = resolve(href);
      if (!ref || ref.fragment || ref.relative === pagePath) continue;
      if (seenLanding.has(ref.relative) || NON_CONTENT_NAV_RE.test(ref.relative)) continue;
      const title = anchor.textContent?.replace(/\s+/g, " ").trim();
      if (!title || title.length > 140) continue;
      seenLanding.add(ref.relative);
      collected.push({ title, path: ref.relative });
    }
    if (collected.length) landing = collected;
  }

  if (!main.length && !side.length && !landing?.length) return null;
  return {
    ...(main.length ? { main } : {}),
    ...(side.length ? { side } : {}),
    ...(landing?.length ? { landing } : {}),
  };
}

interface TreeNode {
  title: string;
  path: string | null;
  fragment: string;
  children: TreeNode[];
}

function folderPrefix(pagePath: string) {
  const idx = pagePath.lastIndexOf("/");
  return idx >= 0 ? pagePath.slice(0, idx + 1) : "";
}

export class SphinxNavigation {
  private readonly pages = new Map<string, string>();
  private readonly pageData = new Map<string, SphinxNavData | null>();

  constructor(
    private readonly baseTree: NavEntry[],
    private readonly entryPath: string,
  ) {}

  add(path: string, title: string, data?: SphinxNavData | null) {
    this.pages.set(path, title);
    this.pageData.set(path, data ?? null);
  }

  entries(): NavEntry[] {
    const hasRealTree = this.baseTree.some((e) => e.title !== null);
    const roots: TreeNode[] = [];
    const nodesByPath = new Map<string, TreeNode[]>();
    const covered = new Set<string>();

    const registerNode = (node: TreeNode) => {
      if (node.path) {
        const list = nodesByPath.get(node.path) ?? [];
        list.push(node);
        nodesByPath.set(node.path, list);
        if (!node.fragment) covered.add(node.path);
      }
    };

    if (hasRealTree) {
      const built = new Map<number, TreeNode>();
      for (const e of this.baseTree) {
        if (e.title === null) continue;
        const node: TreeNode = {
          title: e.title,
          path: e.path && this.pages.has(e.path) ? e.path : null,
          fragment: e.fragment,
          children: [],
        };
        built.set(e.key, node);
        const parentNode = e.parent !== null ? built.get(e.parent) : undefined;
        if (parentNode) parentNode.children.push(node);
        else roots.push(node);
        registerNode(node);
      }
    } else {
      const homeTitle = this.pages.get(this.entryPath) || "首页";
      const homeNode: TreeNode = {
        title: "首页",
        path: this.entryPath,
        fragment: "",
        children: [],
      };
      if (homeTitle && !this.pages.has(this.entryPath)) homeNode.path = null;
      roots.push(homeNode);
      registerNode(homeNode);
    }

    const filterValid = (items: SidebarItem[]): SidebarItem[] => {
      const kept: SidebarItem[] = [];
      for (const item of items) {
        const validPath =
          item.path && this.pages.has(item.path) ? item.path : undefined;
        const children = item.children ? filterValid(item.children) : undefined;
        if (!validPath && !children?.length) continue;
        kept.push({
          title: item.title,
          ...(validPath ? { path: validPath, ...(item.fragment ? { fragment: item.fragment } : {}) } : {}),
          ...(children?.length ? { children } : {}),
        });
      }
      return kept;
    };

    const graft = (
      targetChildren: TreeNode[],
      ancestors: Set<string>,
      items: SidebarItem[],
      allowCoveredReuse = false,
    ): boolean => {
      let changed = false;
      for (const item of items) {
        if (item.path && !item.fragment && ancestors.has(item.path)) continue;
        const match = targetChildren.find(
          (c) =>
            (item.path && c.path === item.path && c.fragment === (item.fragment ?? "")) ||
            (!item.path && c.path === null && c.title === item.title),
        );
        if (match) {
          if (item.children?.length) {
            const nextAnc = new Set(ancestors);
            if (match.path && !match.fragment) nextAnc.add(match.path);
            if (graft(match.children, nextAnc, item.children, allowCoveredReuse)) {
              changed = true;
            }
          }
          continue;
        }
        if (
          !allowCoveredReuse &&
          item.path &&
          !item.fragment &&
          covered.has(item.path)
        ) {
          // If this path already sits elsewhere in the tree, try merging any nested children into its existing node instead of duplicating it.
          const existing = nodesByPath.get(item.path)?.[0];
          if (existing && item.children?.length) {
            const nextAnc = new Set(ancestors);
            nextAnc.add(item.path);
            if (graft(existing.children, nextAnc, item.children, false)) {
              changed = true;
            }
          }
          continue;
        }
        const node: TreeNode = {
          title: item.title,
          path: item.path ?? null,
          fragment: item.fragment ?? "",
          children: [],
        };
        targetChildren.push(node);
        registerNode(node);
        changed = true;
        if (item.children?.length) {
          const nextAnc = new Set(ancestors);
          if (node.path && !node.fragment) nextAnc.add(node.path);
          graft(node.children, nextAnc, item.children, allowCoveredReuse);
        }
      }
      return changed;
    };

    if (!hasRealTree) {
      const contentsData = this.pageData.get("contents.html");
      const entryData = this.pageData.get(this.entryPath);
      const seedItems = contentsData?.main?.length
        ? contentsData.main
        : entryData?.landing;
      if (seedItems?.length) {
        graft(roots, new Set([this.entryPath]), filterValid(seedItems), false);
      }
    }

    // Propagate main toctrees and expanded subpage sidebars across up to 4 topological passes.
    const rootLevelPaths = new Set(roots.map((r) => r.path).filter(Boolean));
    for (let pass = 0; pass < 4; pass++) {
      let progressed = false;
      for (const [pagePath, rawData] of this.pageData) {
        if (!rawData) continue;
        if (
          rawData.main?.length &&
          pagePath !== this.entryPath &&
          !( !hasRealTree && pagePath === "contents.html" )
        ) {
          const host = nodesByPath.get(pagePath)?.[0];
          if (host) {
            const cleaned = filterValid(rawData.main);
            if (graft(host.children, new Set([pagePath]), cleaned, false)) {
              progressed = true;
            }
          }
        }
        if (rawData.side?.length) {
          const cleanedSide = filterValid(rawData.side);
          // Match root items of `side` onto existing nodes (RTD / Furo / Kernel / Classic).
          let matchedExisting = false;
          for (const item of cleanedSide) {
            if (!item.path || item.fragment) continue;
            const existing = nodesByPath.get(item.path)?.[0];
            if (existing) {
              matchedExisting = true;
              if (item.children?.length) {
                if (graft(existing.children, new Set([item.path]), item.children, false)) {
                  progressed = true;
                }
              }
            }
          }
          // PyData Sphinx Theme `bd-docs-nav` renders only the current section's children at sidebar root.
          if (!matchedExisting && pagePath !== this.entryPath) {
            const host = nodesByPath.get(pagePath)?.[0];
            const folder = folderPrefix(pagePath);
            if (
              host &&
              folder &&
              cleanedSide.some((s) => s.path?.startsWith(folder) && !rootLevelPaths.has(s.path))
            ) {
              if (graft(host.children, new Set([pagePath]), cleanedSide, false)) {
                progressed = true;
              }
            }
          }
        }
      }
      if (!progressed) break;
    }

    // Group remaining uncovered pages by URL directory so large API references don't flatten to root.
    interface FolderBranch {
      title: string;
      path?: string;
      children: Map<string, FolderBranch>;
    }
    const fallback = new Map<string, FolderBranch>();
    for (const [path, title] of this.pages) {
      if (covered.has(path)) continue;
      let siblings = fallback;
      let branch: FolderBranch | undefined;
      for (const part of path.split("/")) {
        branch = siblings.get(part);
        if (!branch) {
          branch = { title: part, children: new Map() };
          siblings.set(part, branch);
        }
        siblings = branch.children;
      }
      if (branch) {
        branch.path = path;
        branch.title = title;
      }
    }
    const convertFallback = (siblings: Map<string, FolderBranch>): TreeNode[] => {
      const titleCounts = new Map<string, number>();
      for (const b of siblings.values()) {
        if (b.path) titleCounts.set(b.title, (titleCounts.get(b.title) ?? 0) + 1);
      }
      const list: TreeNode[] = [];
      for (const [part, b] of siblings) {
        const title =
          b.path && (titleCounts.get(b.title) ?? 0) > 1
            ? part.replace(/(?:\/index)?\.html$/i, "") || b.title
            : b.title;
        list.push({
          title,
          path: b.path ?? null,
          fragment: "",
          children: convertFallback(b.children),
        });
      }
      return list;
    };
    roots.push(...convertFallback(fallback));

    const entries: NavEntry[] = [];
    const flatten = (nodes: TreeNode[], parent: number | null) => {
      for (const n of nodes) {
        const key = entries.length;
        entries.push({
          key,
          parent,
          title: n.title,
          path: n.path,
          fragment: n.fragment,
        });
        flatten(n.children, key);
        if (!n.path && entries.length === key + 1) entries.pop();
      }
    };
    flatten(roots, null);
    return entries;
  }
}
