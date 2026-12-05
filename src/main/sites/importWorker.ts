import { parentPort, workerData } from 'node:worker_threads'
import { LibraryDatabase } from '../db'
import { importSphinxDirectory, resyncSphinxDirectory } from './localSphinx'

const { directory, archiveRoot, dbPath, siteId, cancel } = workerData
const db = new LibraryDatabase(dbPath, archiveRoot)
const flag = cancel ? new Int32Array(cancel) : null
const task = siteId ? resyncSphinxDirectory(siteId, archiveRoot, db, { checkCancel() {
  if (flag && Atomics.load(flag, 0)) throw new Error('同步已取消，仍使用原版本')
} }) : importSphinxDirectory(directory, archiveRoot, db, progress => parentPort!.postMessage({ progress }))
void task.then(id => parentPort!.postMessage({ id }), error => parentPort!.postMessage({ error: String(error.message ?? error) }))
  .finally(() => db.close())
