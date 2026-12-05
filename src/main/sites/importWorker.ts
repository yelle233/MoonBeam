import { parentPort, workerData } from 'node:worker_threads'
import { LibraryDatabase } from '../db'
import { importSphinxDirectory } from './localSphinx'

const { directory, archiveRoot, dbPath } = workerData as { directory: string; archiveRoot: string; dbPath: string }
const db = new LibraryDatabase(dbPath, archiveRoot)
void importSphinxDirectory(directory, archiveRoot, db, progress => parentPort!.postMessage({ progress }))
  .then(id => parentPort!.postMessage({ id }), error => parentPort!.postMessage({ error: String(error.message ?? error) }))
  .finally(() => db.close())
