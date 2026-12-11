import { transferableAbortController } from 'node:util'
import { BrowserWindow, ipcMain, session } from 'electron'
import type { SiteImportActivity } from '../../shared/types'
import { cleanupSiteFilesAsync, type LibraryDatabase } from '../db'
import type { PluginManager } from '../pluginManager'
import type { AppPaths } from '../paths'
import type { SiteAssetCacheManager } from './siteAssetCache'

export interface SiteIpcDeps {
  db: LibraryDatabase
  paths: AppPaths
  assetCache: SiteAssetCacheManager
  pluginManager: PluginManager
  getMainWindow: () => BrowserWindow | null
}

export function registerSiteIpc(deps: SiteIpcDeps) {
  const { db, paths, assetCache, pluginManager, getMainWindow } = deps
  const resolveSiteProxy = (url: string) => session.defaultSession.resolveProxy(url)
  const syncAbortControllers = new Map<string, AbortController>()

  async function importSite(url: string, activity?: (event: SiteImportActivity) => void, signal?: AbortSignal) {
    const [{ importSiteSource }, { createElectronSiteBrowser }] = await Promise.all([
      import('./siteTasks'),
      import('./siteBrowser')
    ])
    const browser = createElectronSiteBrowser(resolveSiteProxy, signal)
    try {
      const id = await importSiteSource(url, paths, (site) => {
        const win = getMainWindow()
        if (win && !win.isDestroyed()) win.webContents.send('site:progress', site)
      }, resolveSiteProxy, activity, signal, {
        profiles: pluginManager.listEnabledSiteProfiles(),
        renderPage: browser.render,
        lazyAssets: true
      })
      return db.listDocSites(id)[0]
    } finally {
      await browser.dispose()
    }
  }

  ipcMain.handle('site:resync', async (_e, siteId: string) => {
    await assetCache.cancelSiteCache(siteId)
    const [{ resyncSite }, { createElectronSiteBrowser }] = await Promise.all([
      import('./siteTasks'),
      import('./siteBrowser')
    ])
    const abortCtrl = new AbortController()
    syncAbortControllers.set(siteId, abortCtrl)
    const browser = createElectronSiteBrowser(resolveSiteProxy, abortCtrl.signal)
    try {
      await resyncSite(siteId, paths, resolveSiteProxy, {
        profiles: pluginManager.listEnabledSiteProfiles(),
        renderPage: browser.render
      })
      const site = db.listDocSites(siteId)[0]
      getMainWindow()?.webContents.send('site:progress', site)
      return site
    } finally {
      syncAbortControllers.delete(siteId)
      await browser.dispose()
    }
  })

  ipcMain.handle('site:cancel', async (_e, siteId: string) => {
    const { cancelSiteSync } = await import('./siteTasks')
    cancelSiteSync(siteId)
    syncAbortControllers.get(siteId)?.abort(new Error('同步已取消'))
  })

  ipcMain.handle('site:cache-assets', (_e, siteId: string) => assetCache.cacheSiteAssets(siteId))
  ipcMain.handle('site:cancel-cache', (_e, siteId: string) => assetCache.cancelSiteCache(siteId))
  ipcMain.handle('site:delete-summary', (_e, id: string) => db.getSiteDeleteSummary(id))
  ipcMain.handle('site:delete', async (_e, id: string) => {
    const { cancelSiteSync, waitForSiteWriters } = await import('./siteTasks')
    cancelSiteSync(id)
    syncAbortControllers.get(id)?.abort(new Error('文档站已删除'))
    await assetCache.cancelSiteCache(id, 150)
    await waitForSiteWriters()
    const cleanup = db.deleteSiteRecords(id)
    void cleanupSiteFilesAsync(cleanup)
  })
  ipcMain.handle('site:list', () => db.listDocSites())
  ipcMain.handle('site:pages', (_e, siteId: string) => db.listSitePages(siteId))
  ipcMain.handle('site:nav-trail', (_e, siteId: string, docId: string, fragment: string) =>
    db.siteNavTrail(siteId, docId, fragment)
  )
  ipcMain.handle('site:nav-children', (_e, siteId: string, parent: number | null) =>
    db.siteNavChildren(siteId, parent)
  )
  ipcMain.handle('site:neighbors', (_e, id: string) => db.siteNeighbors(id))
  ipcMain.handle('site:search', (_e, siteId: string, query: string, limit?: number) =>
    db.searchSiteChunks(siteId, query, limit)
  )
  ipcMain.handle('site:toc-summary', (_e, siteId: string, query?: string) =>
    db.getSiteTocSummary(siteId, query)
  )

  const urlImports = new Map<string, AbortController>()
  ipcMain.handle('site:cancel-import', ({ sender }, requestId: string) => {
    urlImports.get(`${sender.id}:${requestId}`)?.abort(new Error('已取消添加'))
  })
  ipcMain.handle('site:import-url', async ({ sender }, url: string, requestId: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('请输入 HTTP(S) 文档站地址')
    const key = `${sender.id}:${requestId}`
    if (urlImports.has(key)) throw new Error('该导入任务已存在')
    const controller = transferableAbortController()
    urlImports.set(key, controller)
    try {
      return await importSite(url, (event) => {
        if (!sender.isDestroyed()) sender.send('site:import-activity', requestId, event)
      }, controller.signal)
    } catch (error) {
      if (controller.signal.aborted && error === controller.signal.reason) return null
      throw error
    } finally {
      urlImports.delete(key)
    }
  })

}
