import type { TocItem } from '../../../shared/types'

export interface OutlineNode {
  item: TocItem
  children: OutlineNode[]
}

export function buildOutlineTree(toc: readonly TocItem[]): OutlineNode[] {
  const roots: OutlineNode[] = []
  const parents: OutlineNode[] = []
  for (const item of toc) {
    while (parents.length && parents[parents.length - 1].item.level >= item.level) parents.pop()
    const node: OutlineNode = { item, children: [] }
    const parent = parents[parents.length - 1]
    if (parent) parent.children.push(node)
    else roots.push(node)
    parents.push(node)
  }
  return roots
}
