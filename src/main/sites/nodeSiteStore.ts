import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LibraryDatabase } from "../db";
import type { DocChunkInput } from "../../shared/types";
import type { LazyAssetEntry, SiteStageHandle, SiteStore } from "../../shared/sites/platform";
import { siteAssetRefs, startSiteStage } from "./siteStage";

const stageDirs = new WeakMap<SiteStageHandle, string>();

export function createNodeSiteStore(archiveRoot: string, db: LibraryDatabase): SiteStore {
  const writeStoredFile = async (dir: string, stored: string, bytes: Uint8Array) => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, stored), bytes, { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; });
  };
  const toStageHandle = (legacy: Awaited<ReturnType<typeof startSiteStage>>): SiteStageHandle => {
    const handle: SiteStageHandle = {
      writeAsset: (stored, bytes) => writeStoredFile(legacy.dir, stored, bytes),
      async writePage(id, hash, html, chunks: DocChunkInput[]) {
        const name = `${id}-${hash}.html`;
        await fs.writeFile(path.join(legacy.dir, name), html);
        await fs.writeFile(path.join(legacy.dir, `${id}.chunks.json`), JSON.stringify(chunks));
        return name;
      },
      addPage: (stagedName, destFilePath) => legacy.add(path.join(legacy.dir, stagedName), destFilePath),
      addAsset: (stored, destFilePath) => legacy.add(path.join(legacy.dir, stored), destFilePath),
      async commit(publish, retireFiles, checkCancel) {
        await legacy.promote(retireFiles, checkCancel ?? (() => {}));
        await publish();
      },
      abort: () => legacy.finish(),
    };
    stageDirs.set(handle, legacy.dir);
    return handle;
  };
  return {
    beginSite: (root, title, profile, pages, entries, scope, pageId, lazyAssets) =>
      db.beginSite(root, title, profile, pages, entries, scope, pageId, lazyAssets),
    listDocSites: (siteId) => db.listDocSites(siteId),
    listSitePages: (siteId) => db.listSitePages(siteId),
    siteSnapshot: (siteId) => db.siteSnapshot(siteId),
    siteNavEntries: (siteId) => db.siteNavEntries(siteId),
    isSiteLazyAssets: (siteId) => db.isSiteLazyAssets(siteId),
    async hasAssetFile(assetDir, stored) {
      try { await fs.access(path.join(archiveRoot, "files", assetDir, stored)); return true; }
      catch { return false; }
    },
    writeDirectAsset: (assetDir, stored, bytes) =>
      writeStoredFile(path.join(archiveRoot, "files", assetDir), stored, bytes),
    async publishInitialPage(siteId, docId, html, hash, chunks, title, inputs, lazyEntries: LazyAssetEntry[], signal) {
      const filePath = `files/${docId}.html`, dest = path.join(archiveRoot, filePath), temp = `${dest}.${randomUUID()}.tmp`;
      let moved = false;
      try {
        await fs.writeFile(temp, html);
        signal?.throwIfAborted();
        await fs.rename(temp, dest);
        moved = true;
        if (lazyEntries.length) db.registerSiteAssets(siteId, lazyEntries);
        db.publishInitialPage(docId, filePath, hash, chunks, title, inputs);
      } finally { if (!moved) await fs.rm(temp, { force: true }); }
    },
    discardPendingSitePage: (siteId, docId) => db.discardPendingSitePage(siteId, docId),
    setInitialNavigation: (siteId, positions, entries) => db.setInitialNavigation(siteId, positions, entries),
    registerSiteAssets: (siteId, assets) => db.registerSiteAssets(siteId, assets),
    pruneSiteAssets: (siteId, liveStored) => db.pruneSiteAssets(siteId, liveStored),
    deleteSite: (siteId) => db.deleteSite(siteId),
    async startStage(siteId) {
      return toStageHandle(await startSiteStage(archiveRoot, siteId, db));
    },
    publishSiteDelta(siteId, revision, title, changes, missing, stage, checkCancel, nav, entries) {
      const dir = stageDirs.get(stage)!;
      return db.publishSiteDelta(
        siteId, revision, title, changes, missing,
        (id) => JSON.parse(readFileSync(path.join(dir, `${id}.chunks.json`), "utf8")),
        checkCancel, nav, entries,
      );
    },
    siteAssetRefs: (siteId, page) => siteAssetRefs(archiveRoot, siteId, page),
  };
}
