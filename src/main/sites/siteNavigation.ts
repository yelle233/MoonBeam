import type { SiteSource } from "./siteSource";
import profile from "./sphinx.json";

export interface NavPosition {
  path: string;
  parent: string | null;
  order: number;
}
// Use the landing page's toctree when present. Ignore section links and repeated sidebar entries.
export function indexNavigation(
  doc: Document,
  source: SiteSource,
  base: string,
  paths: Set<string>,
) {
  const parents = new Map<string, string | null>(),
    owners = new Map<Element, string>();
  for (const li of doc.querySelectorAll(profile.tree)) {
    const anchor = li.querySelector("a[href]");
    if (!anchor || anchor.closest("li") !== li) continue;
    const ref = source.resolve(base, anchor.getAttribute("href")!);
    if (
      !ref ||
      !paths.has(ref.relative) ||
      ref.fragment ||
      ref.relative === "index.html"
    )
      continue;
    const enclosing = li.parentElement?.closest("li");
    const parent = enclosing && owners.get(enclosing);
    // A repeated entry may point back to an ancestor. Only the first occurrence sets its parent.
    if (!parents.has(ref.relative)) parents.set(ref.relative, parent ?? null);
    owners.set(li, ref.relative);
  }
  return parents;
}
export function pageNavigation(
  paths: Set<string>,
  tree: Map<string, string | null>,
  next: Map<string, string | null>,
) {
  const seen = new Set<string>(),
    result: NavPosition[] = [];
  // rel=next determines reading order, even if searchindex sorts by filename.
  for (const start of ["index.html", ...tree.keys(), ...paths]) {
    let p: string | null = start;
    while (p && paths.has(p) && !seen.has(p)) {
      seen.add(p);
      result.push({
        path: p,
        parent: tree.get(p) ?? null,
        order: result.length,
      });
      p = next.get(p) ?? null;
    }
  }
  return result;
}
