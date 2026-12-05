/// <reference types="electron-vite/node" />
import createWorker from './importWorker?nodeWorker'
import type { DocSite } from '../../shared/types'
import type { AppPaths } from '../paths'

// Serialize initial imports, including re-selecting a directory while its first import is running.
let pending = Promise.resolve()
export function importLocalSite(directory: string, paths: AppPaths, progress: (site: DocSite) => void): Promise<string> {
  const result = pending.then(() => new Promise<string>((resolve, reject) => {
    const worker = createWorker({ workerData: { directory, archiveRoot: paths.rootDir, dbPath: paths.dbPath } })
    worker.on('message', msg => {
      if (msg.progress) progress(msg.progress)
      else if (msg.id) resolve(msg.id)
      else reject(new Error(msg.error))
    })
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('文档站导入任务意外结束')))
  }))
  pending = result.then(() => {}, () => {})
  return result
}
