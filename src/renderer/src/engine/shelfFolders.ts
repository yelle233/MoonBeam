import type { DocFormat, OpdsLibraryRecord, ShelfGroup, ShelfOwner } from '../../../shared/types'

export interface ShelfEntryLike {
  id: string
  title: string
  format: DocFormat
  owner: ShelfOwner
}

export function buildGroupMembership(groups: readonly ShelfGroup[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  for (const group of groups) {
    for (const member of group.items) {
      const key = `${member.owner}:${member.id}`
      let set = map.get(key)
      if (!set) {
        set = new Set<string>()
        map.set(key, set)
      }
      set.add(group.id)
    }
  }
  return map
}

export function getItemGroupIds(
  membership: ReadonlyMap<string, ReadonlySet<string>>,
  id: string,
  owner: ShelfOwner
): string[] {
  return Array.from(membership.get(`${owner}:${id}`) ?? [])
}

export function filterShelfFoldersAndItems<T extends ShelfEntryLike>(params: {
  items: readonly T[]
  groups: readonly ShelfGroup[]
  membership: ReadonlyMap<string, ReadonlySet<string>>
  inAllView: boolean
  activeGroupId: string | null
  format: DocFormat | 'all'
  query: string
}): { visibleFolders: ShelfGroup[]; visibleItems: T[] } {
  const { items, groups, membership, inAllView, activeGroupId, format, query } = params
  const q = query.trim().toLowerCase()
  const matchesFormat = (item: T): boolean => format === 'all' || item.format === format
  const matchesQuery = (item: T): boolean =>
    !q || item.title.toLowerCase().includes(q) || item.format.toLowerCase().includes(q)
  const groupsOf = (item: T): ReadonlySet<string> | undefined => membership.get(`${item.owner}:${item.id}`)

  if (activeGroupId !== null) {
    return {
      visibleFolders: [],
      visibleItems: items.filter((item) => matchesFormat(item) && (groupsOf(item)?.has(activeGroupId) ?? false) && matchesQuery(item))
    }
  }

  if (!inAllView) {
    return { visibleFolders: [], visibleItems: items.filter((item) => matchesFormat(item) && matchesQuery(item)) }
  }

  if (!q) {
    const itemsByKey = new Map(items.map((item) => [`${item.owner}:${item.id}`, item] as const))
    const visibleFolders = format === 'all'
      ? [...groups]
      : groups.filter((group) => group.items.some((member) => {
          const found = itemsByKey.get(`${member.owner}:${member.id}`)
          return Boolean(found && matchesFormat(found))
        }))
    return {
      visibleFolders,
      visibleItems: items.filter((item) => matchesFormat(item) && (groupsOf(item)?.size ?? 0) === 0)
    }
  }

  return {
    visibleFolders: groups.filter((group) => group.name.toLowerCase().includes(q)),
    visibleItems: items.filter((item) => matchesFormat(item) && (item.title.toLowerCase().includes(q) || item.format.toLowerCase().includes(q)))
  }
}

export function computeAddItemToGroup(
  currentGroupIds: readonly string[],
  targetGroupId: string
): { nextGroupIds: string[]; changed: boolean } {
  if (currentGroupIds.includes(targetGroupId)) return { nextGroupIds: [...currentGroupIds], changed: false }
  return { nextGroupIds: [...currentGroupIds, targetGroupId], changed: true }
}

export function computeRemoveItemFromGroup(
  currentGroupIds: readonly string[],
  groupId: string
): { nextGroupIds: string[]; changed: boolean } {
  if (!currentGroupIds.includes(groupId)) return { nextGroupIds: [...currentGroupIds], changed: false }
  return { nextGroupIds: currentGroupIds.filter((id) => id !== groupId), changed: true }
}

/**
 * Return OPDS libraries visible on the main bookshelf alongside folders and documents.
 */
export function filterVisibleOpdsLibraries(params: {
  libraries: readonly OpdsLibraryRecord[]
  inAllView: boolean
  activeGroupId: string | null
  format: DocFormat | 'all'
  query: string
}): OpdsLibraryRecord[] {
  const { libraries, inAllView, activeGroupId, format, query } = params
  if (!inAllView || activeGroupId !== null || (format !== 'all' && format !== 'comic')) {
    return []
  }
  const q = query.trim().toLowerCase()
  if (!q) return [...libraries]
  return libraries.filter(
    (lib) => lib.name.toLowerCase().includes(q) || lib.catalogUrl.toLowerCase().includes(q)
  )
}

/**
 * Extract a compact host label from an OPDS catalog URL for bookshelf card subtitles.
 */
export function formatOpdsLibraryHost(catalogUrl: string): string {
  try {
    return new URL(catalogUrl).host || catalogUrl
  } catch {
    return catalogUrl
  }
}
