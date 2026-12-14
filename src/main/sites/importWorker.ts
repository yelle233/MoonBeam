import { parentPort, workerData } from 'node:worker_threads'
import { LibraryDatabase } from '../db'
import { importDocSite, resyncDocSite } from './docSite'
import { httpSiteSource, type SiteRenderRequest, type SiteRenderResult } from './siteSource'

const { url, archiveRoot, dbPath, siteId, deleteSiteId, cancel, signal, profiles, lazyAssets } = workerData
const db = new LibraryDatabase(dbPath, archiveRoot)
const flag = cancel ? new Int32Array(cancel) : null

// Route proxy replies (positional, backwards-compatible) and render replies (by renderId) independently.
const proxyWaiters: Array<{ resolve: (route: string) => void; reject: (err: Error) => void }> = []
let nextRenderId = 0
const renderWaiters = new Map<number, { resolve: (res: SiteRenderResult) => void; reject: (err: Error) => void }>()
parentPort!.on('message', (msg) => {
  if (typeof msg.renderId === 'number') {
    const waiter = renderWaiters.get(msg.renderId)
    if (!waiter) return
    renderWaiters.delete(msg.renderId)
    if (msg.renderError) waiter.reject(new Error(msg.renderError))
    else waiter.resolve(msg.renderResult)
    return
  }
  const waiter = proxyWaiters.shift()
  if (!waiter) return
  if (msg.error) waiter.reject(new Error(msg.error))
  else waiter.resolve(msg.route)
})

let proxyQueue = Promise.resolve()
function resolveProxy(targetUrl: string): Promise<string> {
  const reply = proxyQueue.then(() => new Promise<string>((resolve, reject) => {
    signal?.throwIfAborted()
    proxyWaiters.push({ resolve, reject })
    parentPort!.postMessage({ resolveProxy: targetUrl })
  }))
  proxyQueue = reply.then(() => {}, () => {})
  return reply
}

function renderPage(req: SiteRenderRequest): Promise<SiteRenderResult> {
  return new Promise<SiteRenderResult>((resolve, reject) => {
    signal?.throwIfAborted()
    if (flag && Atomics.load(flag, 0)) {
      reject(new Error('同步已取消，仍使用原版本'))
      return
    }
    const renderId = ++nextRenderId
    renderWaiters.set(renderId, { resolve, reject })
    parentPort!.postMessage({ renderPage: req, renderId })
  })
}

async function run() {
  if (deleteSiteId) { db.deleteSite(deleteSiteId); return deleteSiteId }
  if (siteId) return resyncDocSite(siteId, archiveRoot, db, {
    resolveProxy,
    profiles,
    renderPage,
    checkCancel() {
      if (flag && Atomics.load(flag, 0)) throw new Error('同步已取消，仍使用原版本')
    }
  })
  return importDocSite(httpSiteSource(url, resolveProxy, signal), archiveRoot, db,
    progress => parentPort!.postMessage({ progress }),
    activity => parentPort!.postMessage({ activity }),
    signal,
    { profiles, renderPage, lazyAssets: Boolean(lazyAssets) })
}
void run().then(id => parentPort!.postMessage({ id }), error => parentPort!.postMessage(signal?.aborted && error === signal.reason ? { cancelled: true } : { error: String(error.message ?? error) }))
  .finally(() => { db.close(); parentPort!.close() })
