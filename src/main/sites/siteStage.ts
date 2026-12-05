import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { LibraryDatabase } from '../db'
import type { PageInputs, SiteDocState } from './snapshot'

interface Journal { siteId: string; candidates: string[]; retired: string[] }

// v1 pages predate the dependency column, but their archived image URLs already
// contain immutable filenames. Include these too when deciding what can be removed.
export async function siteAssetRefs(root: string, siteId: string, page: SiteDocState): Promise<string[]> {
  if (page.inputs) {
    const inputs: PageInputs = JSON.parse(page.inputs)
    return Object.values(inputs.assets).map(asset => `files/site-${siteId}-assets/${asset.stored}`)
  }
  if (!page.filePath) return []
  const html = await fs.readFile(path.join(root, page.filePath), 'utf8')
  return Array.from(html.matchAll(/src="moonbeam-asset:\/\/(files\/[^"/]+-assets\/[a-f0-9]+\.[a-z0-9]+)"/g), m => m[1])
    .filter(file => file.startsWith(`files/site-${siteId}-assets/`))
}

// Recovery can run before import/resync workers start. Only files named in a completed
// journal may have crossed from staging to files/. SQLite references decide which survive.
async function finishStage(root: string, dir: string, db: LibraryDatabase) {
  let text: string | undefined
  try { text = await fs.readFile(path.join(dir, 'journal.json'), 'utf8') }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
  if (text) {
    const { siteId, candidates, retired } = JSON.parse(text) as Journal
    const live = new Set<string>()
    for (const page of db.siteSnapshot(siteId).pages) {
      if (page.filePath) live.add(page.filePath)
      for (const file of await siteAssetRefs(root, siteId, page)) live.add(file)
    }
    for (const file of new Set([...candidates, ...retired])) {
      if (live.has(file)) continue
      const abs = path.resolve(root, file)
      if (!abs.startsWith(path.resolve(root, 'files') + path.sep)) throw new Error('归档路径无效')
      await fs.rm(abs, { force: true })
    }
  }
  await fs.rm(dir, { recursive: true, force: true })
}

export async function recoverSiteStages(root: string, db: LibraryDatabase) {
  const base = path.join(root, 'site-staging')
  let dirs
  try { dirs = await fs.readdir(base, { withFileTypes: true }) }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; throw err }
  for (const dir of dirs) if (dir.isDirectory()) await finishStage(root, path.join(base, dir.name), db)
}

export async function startSiteStage(root: string, siteId: string, db: LibraryDatabase) {
  const dir = path.join(root, 'site-staging', randomUUID())
  await fs.mkdir(dir, { recursive: true })
  const targets = new Map<string, string>()
  return {
    dir,
    add: (temp: string, dest: string) => targets.set(dest, temp),
    async promote(retired: string[], checkCancel: () => void) {
      const candidates: string[] = []
      for (const file of targets.keys()) {
        try { await fs.access(path.join(root, file)) }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; candidates.push(file) }
      }
      const journal: Journal = { siteId, candidates, retired }
      await fs.writeFile(path.join(dir, 'journal.tmp'), JSON.stringify(journal))
      await fs.rename(path.join(dir, 'journal.tmp'), path.join(dir, 'journal.json'))
      for (const file of candidates) {
        checkCancel()
        const target = path.join(root, file)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.rename(targets.get(file)!, target)
      }
    },
    finish: () => finishStage(root, dir, db)
  }
}
