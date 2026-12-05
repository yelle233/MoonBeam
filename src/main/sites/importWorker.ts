import { parentPort, workerData } from 'node:worker_threads'
import { LibraryDatabase } from '../db'
import { importSphinxSite, resyncSphinxSite } from './sphinxSite'
import { httpSiteSource, localSiteSource } from './siteSource'

const { directory, url, archiveRoot, dbPath, siteId, deleteSiteId, cancel } = workerData
const db = new LibraryDatabase(dbPath, archiveRoot)
const flag = cancel ? new Int32Array(cancel) : null
// Requests in one import are serial; only the Electron host resolves system/PAC routes.
function resolveProxy(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    parentPort!.once('message', msg => msg.error ? reject(new Error(msg.error)) : resolve(msg.route))
    parentPort!.postMessage({ resolveProxy: url })
  })
}
async function run() {
  if (deleteSiteId) { db.deleteSite(deleteSiteId); return deleteSiteId }
  if (siteId) return resyncSphinxSite(siteId, archiveRoot, db, { resolveProxy, checkCancel() {
    if (flag && Atomics.load(flag, 0)) throw new Error('同步已取消，仍使用原版本')
  } })
  const source = url !== undefined ? httpSiteSource(url, resolveProxy) : await localSiteSource(directory, resolveProxy)
  return importSphinxSite(source, archiveRoot, db,
    progress => parentPort!.postMessage({ progress }),
    url !== undefined ? activity => parentPort!.postMessage({ activity }) : undefined)
}
void run().then(id => parentPort!.postMessage({ id }), error => parentPort!.postMessage({ error: String(error.message ?? error) }))
  .finally(() => db.close())
