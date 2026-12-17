import type { DocSite, SiteImportActivity } from '../../shared/types'
import type { SiteProfile } from '../../shared/plugins'
import type { SiteSnapshot } from '../../shared/sites/platform'
import { importDocSiteCore } from '../../shared/sites/docSiteEngine'
import { resyncDocSiteCore } from '../../shared/sites/docSiteEngine'
import { createAndroidSiteStore } from './androidSiteStore'
import { createAndroidSiteRenderer, createAndroidSiteSourceForRoot, openAndroidSiteSource, originOf, scopeRootOf } from './androidSiteSource'
import type { NativeInvoke } from './androidSiteSource'
import { webSitePlatform } from './webSitePlatform'

type LoadedSiteProfile = SiteProfile & { pluginId?: string }

interface ActiveTask {
  controller: AbortController
  taskId: string
}

const activeImports = new Map<string, ActiveTask>()
const activeSyncs = new Map<string, ActiveTask>()
const activeWriters = new Set<Promise<unknown>>()

// Deletion waits this long for in-flight writers to settle before the native delete runs.
const WRITER_SETTLE_MS = 2_000

function track<T>(work: Promise<T>): Promise<T> {
  activeWriters.add(work)
  const forget = () => {
    activeWriters.delete(work)
  }
  work.then(forget, forget)
  return work
}

/** Aborting a task also tells the native fetcher and renderer to drop its sockets and WebView work. */
function bindCancellation(task: ActiveTask, invokeNative: NativeInvoke): void {
  task.controller.signal.addEventListener('abort', () => {
    void invokeNative('site-http:cancel', [task.taskId]).catch(() => undefined)
    void invokeNative('site-render:cancel', [task.taskId]).catch(() => undefined)
  }, { once: true })
}

async function loadProfiles(invokeNative: NativeInvoke): Promise<LoadedSiteProfile[]> {
  return invokeNative<LoadedSiteProfile[]>('plugin:list-site-profiles')
}

/** Imports a DocSite entered as a URL. Progress and activity come from the shared engine. */
export async function importAndroidSiteUrl(
  url: string,
  requestId: string,
  onActivity: (activity: SiteImportActivity) => void,
  invokeNative: NativeInvoke,
  emitProgress: (site: DocSite) => void,
): Promise<DocSite | null> {
  const controller = new AbortController()
  const task: ActiveTask = { controller, taskId: `import:${requestId}` }
  activeImports.set(requestId, task)
  bindCancellation(task, invokeNative)
  try {
    const origin = originOf(scopeRootOf(url))
    const profiles = await loadProfiles(invokeNative)
    const source = await openAndroidSiteSource(url, task.taskId, invokeNative, controller.signal)
    const siteId = await track(importDocSiteCore(source, createAndroidSiteStore(invokeNative), webSitePlatform, {
      progress: emitProgress,
      activity: onActivity,
      signal: controller.signal,
      profiles,
      renderPage: createAndroidSiteRenderer(task.taskId, invokeNative, origin),
      lazyAssets: true,
    }))
    const site = await invokeNative<DocSite | null>('site:get', [siteId])
    if (site) emitProgress(site)
    return site
  } catch (error) {
    if (controller.signal.aborted) return null
    throw error
  } finally {
    activeImports.delete(requestId)
  }
}

export function cancelAndroidSiteImport(requestId: string): void {
  activeImports.get(requestId)?.controller.abort()
}

/** Re-syncs an existing site with the same profiles and lazy-asset setting it was imported with. */
export async function resyncAndroidSite(
  siteId: string,
  invokeNative: NativeInvoke,
  emitProgress: (site: DocSite) => void,
): Promise<DocSite> {
  if (activeSyncs.has(siteId)) throw new Error('该站点正在同步')
  const controller = new AbortController()
  const task: ActiveTask = { controller, taskId: `sync:${siteId}:${Date.now()}` }
  activeSyncs.set(siteId, task)
  bindCancellation(task, invokeNative)
  try {
    const snapshot = await invokeNative<SiteSnapshot>('site-store:snapshot', [siteId])
    const store = createAndroidSiteStore(invokeNative)
    const profiles = await loadProfiles(invokeNative)
    const lazyAssets = await store.isSiteLazyAssets(siteId)
    await track(resyncDocSiteCore(
      siteId,
      (root) => createAndroidSiteSourceForRoot(root, { taskId: task.taskId, invokeNative, signal: controller.signal }),
      store,
      webSitePlatform,
      {
        signal: controller.signal,
        profiles,
        renderPage: createAndroidSiteRenderer(task.taskId, invokeNative, originOf(new URL(snapshot.root))),
        lazyAssets,
      },
    ))
    const site = await invokeNative<DocSite>('site:get', [siteId])
    emitProgress(site)
    return site
  } finally {
    activeSyncs.delete(siteId)
  }
}

export function cancelAndroidSiteSync(siteId: string): void {
  activeSyncs.get(siteId)?.controller.abort()
}

/** Cancels any running sync, imports, and cache for the site, lets writers settle briefly, then deletes it natively. */
export async function deleteAndroidSite(siteId: string, invokeNative: NativeInvoke): Promise<void> {
  cancelAndroidSiteSync(siteId)
  await invokeNative('site:cancel-cache', [siteId]).catch(() => undefined)
  if (activeWriters.size > 0) {
    await Promise.race([
      Promise.allSettled([...activeWriters]),
      new Promise((resolve) => setTimeout(resolve, WRITER_SETTLE_MS)),
    ])
  }
  await invokeNative('site:delete', [siteId])
}
