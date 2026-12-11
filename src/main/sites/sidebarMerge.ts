import type { NavEntry } from "./siteNavigation";

// The static HTML contains the siblings of a collapsed category, but may omit its children.
export interface SidebarItem {
  title: string;
  path?: string;
  fragment?: string;
  children?: SidebarItem[];
}

interface Branch {
  title: string;
  path?: string;
  fragment?: string;
  children: Map<string, Branch>;
}

// Collect in sitemap order. Within each sidebar, sibling order comes from the source menu.
export class SidebarMerge {
  private readonly roots = new Map<string, Branch>();
  private readonly pages = new Map<string, string>();

  add(path: string, title: string, sidebar: SidebarItem[]) {
    this.pages.set(path, title);
    function merge(items: SidebarItem[], siblings: Map<string, Branch>) {
      for (const item of items) {
        const key = JSON.stringify([
          !!item.children,
          item.title,
          item.path,
          item.fragment,
        ]);
        let branch = siblings.get(key);
        if (!branch) {
          branch = {
            title: item.title,
            path: item.path,
            fragment: item.fragment,
            children: new Map(),
          };
          siblings.set(key, branch);
        }
        if (item.children) merge(item.children, branch.children);
      }
    }
    merge(sidebar, this.roots);
  }

  entries(): NavEntry[] {
    const entries: NavEntry[] = [],
      covered = new Set<string>();
    const append = (siblings: Map<string, Branch>, parent: number | null) => {
      for (const branch of siblings.values()) {
        const path =
          branch.path && this.pages.has(branch.path) ? branch.path : null;
        const fragment = path ? (branch.fragment ?? "") : "";
        if (path && !fragment) covered.add(path);
        const key = entries.length;
        entries.push({ key, parent, title: branch.title, path, fragment });
        append(branch.children, key);
        if (!path && entries.length === key + 1) entries.pop();
      }
    };
    append(this.roots, null);

    // Keep pages reachable even when a theme omits the sidebar. Only uncovered pages
    // use the URL hierarchy; a route can be both a document and a parent folder.
    const fallback = new Map<string, Branch>();
    for (const [path, title] of this.pages) {
      if (covered.has(path)) continue;
      let siblings = fallback,
        branch: Branch | undefined;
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
    append(fallback, null);
    return entries;
  }
}
