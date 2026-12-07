import type { SidebarItem } from './docusaurusNavigation'
import type { SphinxNavData } from './sphinxNavigation'
import { createHash } from 'node:crypto'

// Keep forward links stable when a sitemap candidate leaves and later rejoins the scope.
export function scopedPageId(siteId: string, path: string) {
  return createHash('sha256').update(siteId).update('\0').update(path).digest('hex')
}

// Saved only when the corresponding archive is published. A v1 archive has no stamps
// and is indexed on its first resync. Resource names are relative to the site's assets.
export interface PageInputs {
  stamp: string
  sidebar?: SidebarItem[]
  sphinxNav?: SphinxNavData | null
  next?: string | null
  // Absent on pre-external-image snapshots; false retries unavailable images on resync.
  imagesComplete?: boolean
  assets: Record<string, { stamp: string; stored: string; lazy?: boolean }>
}
export interface SiteDocState {
  id: string; path: string; title: string; filePath: string | null; hash: string | null
  order: number; removed: number; inputs: string | null
}
export interface PageChange {
  id: string; path: string; title: string; order: number; inputs: PageInputs
  content?: { filePath: string; hash: string }
}
