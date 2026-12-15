import type { DocChunkInput, DocSite, SitePage } from '../../shared/types'
import type { LazyAssetEntry, SiteSnapshot, SiteStageHandle, SiteStore } from '../../shared/sites/platform'
import type { NavEntry, NavPosition } from '../../shared/sites/siteNavigation'
import type { PageChange, PageInputs, SiteDocState } from '../../shared/sites/snapshot'
import { encodeBase64 } from './webSitePlatform'
import type { NativeInvoke } from './androidSiteSource'

interface StageDelta {
  siteId: string
  revision: number
  title: string
  changes: PageChange[]
  missing: string[]
  nav: NavPosition[]
  entries?: NavEntry[]
}

/**
 * One resync stage. Native commit applies every queued write in a single journaled transaction, so the delta,
 * lazy-asset registrations, and prune flag are collected here and sent together from commit().
 */
class AndroidStage implements SiteStageHandle {
  readonly targets: Array<{ from: string; dest: string }> = []
  delta: StageDelta | null = null
  lazyRegistrations: LazyAssetEntry[] = []
  pruneLazy = false

  constructor(
    readonly stageId: string,
    private readonly invokeNative: NativeInvoke,
    private readonly onDone: () => void,
  ) {}

  async writeAsset(stored: string, bytes: Uint8Array): Promise<void> {
    await this.invokeNative('site-store:stage-write-asset', [this.stageId, stored, encodeBase64(bytes)])
  }

  async writePage(id: string, hash: string, html: string, chunks: DocChunkInput[]): Promise<string> {
    return this.invokeNative<string>('site-store:stage-write-page', [this.stageId, id, hash, html, JSON.stringify(chunks)])
  }

  addPage(stagedName: string, destFilePath: string): void {
    this.targets.push({ from: stagedName, dest: destFilePath })
  }

  addAsset(stored: string, destFilePath: string): void {
    this.targets.push({ from: stored, dest: destFilePath })
  }

  async commit(publish: () => Promise<void>, retireFiles: string[], checkCancel?: () => void): Promise<void> {
    try {
      await publish()
      checkCancel?.()
      const delta = this.delta
      if (!delta) throw new Error('站点发布缺少变更记录')
      await this.invokeNative('site-store:stage-commit', [{
        stageId: this.stageId,
        siteId: delta.siteId,
        revision: delta.revision,
        title: delta.title,
        changesJson: JSON.stringify(delta.changes),
        missingJson: JSON.stringify(delta.missing),
        navJson: JSON.stringify(delta.nav),
        entriesJson: delta.entries ? JSON.stringify(delta.entries) : null,
        targetsJson: JSON.stringify(this.targets),
        retiredJson: JSON.stringify(retireFiles),
        lazyRegistrationsJson: JSON.stringify(this.lazyRegistrations),
        pruneLazy: this.pruneLazy,
      }])
    } finally {
      this.onDone()
    }
  }

  async abort(): Promise<void> {
    try {
      await this.invokeNative('site-store:stage-abort', [this.stageId])
    } finally {
      this.onDone()
    }
  }
}

/** SiteStore over the native `site-store:*` and `site:*` channels in MainActivity.kt. */
export function createAndroidSiteStore(invokeNative: NativeInvoke): SiteStore {
  let activeStage: AndroidStage | null = null

  return {
    beginSite(root, title, profile, pages, entries, scope, pageId, lazyAssets) {
      return invokeNative<string>('site-store:begin', [{
        root,
        title,
        profile,
        pages,
        entries,
        scope,
        lazyAssets,
        // Plugin profiles derive page ids from the site id (scopedPageId); Sphinx uses random ids.
        scoped: typeof pageId === 'function',
      }])
    },
    async listDocSites(siteId?: string): Promise<DocSite[]> {
      if (siteId === undefined) return invokeNative<DocSite[]>('site:list')
      const site = await invokeNative<DocSite | null>('site:get', [siteId])
      return site ? [site] : []
    },
    listSitePages(siteId: string): Promise<SitePage[]> {
      return invokeNative<SitePage[]>('site:pages', [siteId])
    },
    siteSnapshot(siteId: string): Promise<SiteSnapshot> {
      return invokeNative<SiteSnapshot>('site-store:snapshot', [siteId])
    },
    siteNavEntries(siteId: string): Promise<NavEntry[]> {
      return invokeNative<NavEntry[]>('site-store:nav-entries', [siteId])
    },
    isSiteLazyAssets(siteId: string): Promise<boolean> {
      return invokeNative<boolean>('site-store:is-lazy', [siteId])
    },
    hasAssetFile(assetDir: string, stored: string): Promise<boolean> {
      return invokeNative<boolean>('site-store:has-asset', [assetDir, stored])
    },
    async writeDirectAsset(assetDir: string, stored: string, bytes: Uint8Array): Promise<void> {
      await invokeNative('site-store:write-asset', [assetDir, stored, encodeBase64(bytes)])
    },
    async publishInitialPage(siteId, docId, html, hash, chunks, title, inputs: PageInputs, lazyEntries, signal) {
      if (signal?.aborted) throw signal.reason
      await invokeNative('site-store:publish-initial', [{
        siteId,
        docId,
        html,
        hash,
        chunks,
        title,
        inputsJson: JSON.stringify(inputs),
        lazyEntries,
      }])
    },
    async discardPendingSitePage(siteId: string, docId: string): Promise<void> {
      await invokeNative('site-store:discard-pending', [siteId, docId])
    },
    async setInitialNavigation(siteId: string, positions: NavPosition[], entries?: NavEntry[]): Promise<void> {
      await invokeNative('site-store:set-initial-nav', [{ siteId, positions, entries: entries ?? null }])
    },
    async registerSiteAssets(siteId: string, assets: LazyAssetEntry[]): Promise<void> {
      if (activeStage) {
        activeStage.lazyRegistrations.push(...assets)
        return
      }
      if (assets.length) await invokeNative('site-store:register-assets', [siteId, assets])
    },
    async pruneSiteAssets(siteId: string, liveStored: ReadonlySet<string>): Promise<void> {
      if (activeStage) {
        activeStage.pruneLazy = true
        return
      }
      await invokeNative('site-store:prune-assets', [siteId, [...liveStored]])
    },
    async deleteSite(siteId: string): Promise<void> {
      await invokeNative('site:delete', [siteId])
    },
    async startStage(siteId: string): Promise<SiteStageHandle> {
      const stageId = await invokeNative<string>('site-store:stage-start', [siteId])
      const stage = new AndroidStage(stageId, invokeNative, () => {
        if (activeStage === stage) activeStage = null
      })
      activeStage = stage
      return stage
    },
    async publishSiteDelta(siteId, revision, title, changes, missing, stage, checkCancel, nav, entries) {
      checkCancel()
      if (!(stage instanceof AndroidStage)) throw new Error('站点发布暂存已失效')
      stage.delta = { siteId, revision, title, changes, missing, nav, entries }
    },
    siteAssetRefs(siteId: string, page: SiteDocState): Promise<string[]> {
      return invokeNative<string[]>('site-store:asset-refs', [siteId, page])
    },
  }
}
