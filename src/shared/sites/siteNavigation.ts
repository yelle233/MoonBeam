/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { SiteSource } from './platform'
import profile from './sphinx.json'

// Keys identify occurrences within one snapshot, not documents. The same target
// can appear under two branches, and a fragment or a group can itself be a parent.
export interface NavEntry {
  key: number; parent: number | null; title: string | null; path: string | null; fragment: string
}
export type NavPosition = { path: string; order: number }

export function indexNavigation(
  doc: Document,
  source: SiteSource,
  base: string,
  paths: Set<string>,
  treeSelector = profile.tree,
  entryPath = 'index.html',
  resolveRef?: (base: string, href: string) => { relative: string; fragment: string } | null,
): NavEntry[] {
  // Partition before choosing a copy: some themes put a short outline in nav
  // and a full tree in the article; others only have an unlabelled sidebar.
  const regions = new Map<Element | Document, Element[]>()
  for (const el of doc.querySelectorAll(treeSelector)) {
    const li = el.closest('li') ?? el
    const region = li.closest('nav, [role="navigation"], aside, .sphinxsidebar, [role="main"], main') ?? doc
    const group = regions.get(region)
    if (group) {
      if (!group.includes(li)) group.push(li)
    } else regions.set(region, [li])
  }
  const resolve = resolveRef ?? ((b, href) => source.resolve(b, href))
  let entries: NavEntry[] = [], coverage = 0, depth = 0, sidebar = false
  for (const [region, items] of regions) {
    const nodes = extractRegion(items, resolve, base, paths)
    const targets = new Set(nodes.filter(n => n.path).map(n => JSON.stringify([n.path,n.fragment]))).size
    const depths = new Map<number, number>()
    let levels = 0
    for (const n of nodes) {
      const d = 1 + (n.parent === null ? 0 : depths.get(n.parent) ?? 0)
      depths.set(n.key, d); levels = Math.max(levels, d)
    }
    const isSidebar = region !== doc && (region as Element).matches('nav, [role="navigation"], aside, .sphinxsidebar')
    if (targets > coverage || (targets === coverage && (levels > depth || (levels === depth && isSidebar && !sidebar)))) {
      entries = nodes; coverage = targets; depth = levels; sidebar = isSidebar
    }
  }
  // A null label uses the live page title and reading order in the flat fallback.
  if (!entries.length) return [...paths].map((path, key) => ({ key, parent: null, title: null, path, fragment: '' }))
  if (!entries.some(e => e.path === entryPath && !e.fragment))
    entries.unshift({ key: -1, parent: null, title: '首页', path: entryPath, fragment: '' })
  return entries
}

function extractRegion(
  items: Element[],
  resolve: (base: string, href: string) => { relative: string; fragment: string } | null,
  base: string,
  paths: Set<string>,
): NavEntry[] {
  const entries: NavEntry[] = []
  const add = (parent: number | null, title: string, path: string | null, fragment = '') => {
    const key = entries.length
    entries.push({ key, parent, title, path, fragment })
    return key
  }
  const owners = new Map<Element, number>()
  const captions = new Map<Element, number>()
  for (const li of items) {
    const parentLi = li.parentElement?.closest('li')
    let parent = parentLi ? owners.get(parentLi) ?? null : null
    const caption = !parentLi && li.parentElement?.previousElementSibling
    if (caption && caption.matches('.caption, [role="heading"]') && caption.textContent?.trim()) {
      if (!captions.has(caption)) captions.set(caption, add(null, caption.textContent.trim(), null))
      parent = captions.get(caption)!
    }
    const anchor = li.matches('a[href]') ? li : li.querySelector('a[href]')
    const ownAnchor = anchor && (!anchor.closest('li') || anchor.closest('li') === li) ? anchor : null
    const ref = ownAnchor && resolve(base, ownAnchor.getAttribute('href')!)
    const title = (ownAnchor?.textContent ?? Array.from(li.childNodes)
      .filter(n => !['UL','OL'].includes(n.nodeName.toUpperCase())).map(n => n.textContent).join(' ')).trim()
    if (title && ref && paths.has(ref.relative)) owners.set(li, add(parent, title, ref.relative, ref.fragment))
    else if (title && li.querySelector('ul, ol')) owners.set(li, add(parent, title, null))
    else if (parent !== null) owners.set(li, parent)
  }
  // A caption or linkless group is useful only if a descendant has a target.
  const keep = new Set<number>()
  for (let i = entries.length - 1; i >= 0; i--) {
    const n = entries[i]
    if (n.path || keep.has(n.key)) { keep.add(n.key); if (n.parent !== null) keep.add(n.parent) }
  }
  return entries.filter(n => keep.has(n.key))
}

export function pageNavigation(paths: Set<string>, tree: NavEntry[], next: Map<string, string | null>, entryPath = 'index.html') {
  const seen = new Set<string>(), result: NavPosition[] = []
  for (const start of [entryPath, ...tree.filter(n => n.path && !n.fragment).map(n => n.path!), ...paths]) {
    let p: string | null = start
    while (p && paths.has(p) && !seen.has(p)) {
      seen.add(p); result.push({ path: p, order: result.length }); p = next.get(p) ?? null
    }
  }
  return result
}
