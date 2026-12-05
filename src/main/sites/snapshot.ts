// Saved only when the corresponding archive is published. A v1 archive has no stamps
// and is indexed on its first resync. Resource names are relative to the site's assets.
export interface PageInputs {
  stamp: string
  next?: string | null
  assets: Record<string, { stamp: string; stored: string }>
}
export interface SiteDocState {
  id: string; path: string; title: string; filePath: string | null; hash: string | null
  parent: string | null; order: number; removed: number; inputs: string | null
}
export interface PageChange {
  id: string; path: string; title: string; order: number; inputs: PageInputs
  content?: { filePath: string; hash: string }
}
