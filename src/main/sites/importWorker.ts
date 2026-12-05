import { parentPort, workerData } from 'node:worker_threads'
import { LibraryDatabase } from '../db'
import { importSphinxSite, resyncSphinxSite } from './sphinxSite'
import { httpSiteSource, localSiteSource } from './siteSource'

const { directory, url, archiveRoot, dbPath, siteId, cancel } = workerData
const db = new LibraryDatabase(dbPath, archiveRoot)
const flag = cancel ? new Int32Array(cancel) : null
async function run() {
  return siteId ? resyncSphinxSite(siteId, archiveRoot, db, { checkCancel() {
  if (flag && Atomics.load(flag, 0)) throw new Error('同步已取消，仍使用原版本')
} }) : importSphinxSite(url !== undefined ? httpSiteSource(url) : await localSiteSource(directory), archiveRoot, db, progress => parentPort!.postMessage({ progress }))
}
void run().then(id => parentPort!.postMessage({ id }), error => parentPort!.postMessage({ error: String(error.message ?? error) }))
  .finally(() => db.close())
