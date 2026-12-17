import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { SiteCacheResult } from "../../shared/types";
import type { LibraryDatabase } from "../db";
import { downloadSlots, limitActive } from "./importConcurrency";
import type { ProxyResolver } from "./siteConnection";
import { detectImageMime } from "./siteImage";
import { createSiteAssetFetcher } from "./siteSource";

type AssetFetcher = ReturnType<typeof createSiteAssetFetcher>;

interface AssetLookup {
  siteId: string;
  stored: string;
  remoteUrl: string;
  kind: "site" | "origin" | "external";
  siteRoot: string;
  mime: string | null;
  stamp: string | null;
  cached: number;
}

function isPermanentAssetError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
  return /不是图片|文档站资源过大|不支持的图片内容|请求超出|HTTP (?:400|401|403|404|410|414|415)/.test(
    error.message,
  );
}

/**
 * Coordinates read-through caching for `moonbeam-asset://` and explicit
 * full-site offline asset caching without holding the site worker queue.
 */
export class SiteAssetCacheManager {
  private readonly sharedFetcher: AssetFetcher;
  private readonly inflight = new Map<
    string,
    Promise<{ bytes: Uint8Array; mime: string }>
  >();
  private readonly inflightBySite = new Map<string, Set<Promise<unknown>>>();
  private readonly activeJobs = new Map<
    string,
    { controller: AbortController; promise: Promise<SiteCacheResult> }
  >();

  constructor(
    private readonly db: LibraryDatabase,
    private readonly archiveRoot: string,
    private readonly resolveProxy?: ProxyResolver,
    private readonly onProgress?: (siteId: string) => void,
  ) {
    this.sharedFetcher = createSiteAssetFetcher(resolveProxy);
  }

  private trackInflight<T>(siteId: string, promise: Promise<T>): Promise<T> {
    let set = this.inflightBySite.get(siteId);
    if (!set) {
      set = new Set();
      this.inflightBySite.set(siteId, set);
    }
    set.add(promise);
    const cleanup = () => {
      set?.delete(promise);
      if (set && set.size === 0) this.inflightBySite.delete(siteId);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  private async ensureCached(
    item: AssetLookup,
    fetcher: AssetFetcher,
    priority: number,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; mime: string }> {
    const dir = path.join(
      this.archiveRoot,
      "files",
      `site-${item.siteId}-assets`,
    );
    const absPath = path.join(dir, item.stored);
    try {
      const bytes = await fs.readFile(absPath);
      const mime =
        item.mime ?? detectImageMime(bytes) ?? "application/octet-stream";
      if (item.cached === 0) {
        this.db.markSiteAssetCached(
          item.siteId,
          item.stored,
          mime,
          item.stamp ?? item.remoteUrl,
        );
      }
      return { bytes, mime };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const cacheKey = `${item.siteId}\0${item.stored}`;
    const existing = this.inflight.get(cacheKey);
    if (existing) return existing;

    const work = this.trackInflight(
      item.siteId,
      (async () => {
        signal?.throwIfAborted();
        const resource = await fetcher(
          item.siteRoot,
          item.remoteUrl,
          item.kind,
          priority,
        );
        const bytes = resource.bytes;
        if (!bytes) throw new Error(`缺少图片内容：${item.remoteUrl}`);
        const mime =
          resource.imageMime ??
          detectImageMime(bytes) ??
          "application/octet-stream";
        signal?.throwIfAborted();
        if (!this.db.siteExists(item.siteId)) {
          throw new Error("文档站已删除");
        }
        await fs.mkdir(dir, { recursive: true });
        const temp = `${absPath}.${randomUUID()}.tmp`;
        let moved = false;
        try {
          await fs.writeFile(temp, bytes);
          signal?.throwIfAborted();
          if (!this.db.siteExists(item.siteId)) {
            throw new Error("文档站已删除");
          }
          await fs.rename(temp, absPath);
          moved = true;
        } finally {
          if (!moved) await fs.rm(temp, { force: true }).catch(() => {});
        }
        this.db.markSiteAssetCached(
          item.siteId,
          item.stored,
          mime,
          resource.stamp,
        );
        return { bytes, mime };
      })().finally(() => {
        this.inflight.delete(cacheKey);
      }),
    );

    this.inflight.set(cacheKey, work);
    return work;
  }

  async serveSiteAsset(
    siteId: string,
    stored: string,
    absPath: string,
  ): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const row = this.db.getSiteAsset(siteId, stored);
    try {
      const bytes = await fs.readFile(absPath);
      const mime =
        row?.mime ?? detectImageMime(bytes) ?? "application/octet-stream";
      if (row && row.cached === 0) {
        this.db.markSiteAssetCached(
          siteId,
          stored,
          mime,
          row.stamp ?? row.remoteUrl,
        );
        this.onProgress?.(siteId);
      }
      return { bytes, mime };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (!row) return null;
    try {
      const result = await this.ensureCached(row, this.sharedFetcher, 0);
      this.onProgress?.(siteId);
      return result;
    } catch {
      return null;
    }
  }

  cacheSiteAssets(siteId: string): Promise<SiteCacheResult> {
    const active = this.activeJobs.get(siteId);
    if (active) return active.promise;

    const controller = new AbortController();
    const promise = (async (): Promise<SiteCacheResult> => {
      if (!this.db.siteExists(siteId)) {
        throw new Error("文档站不存在");
      }
      const pending = this.db.listPendingSiteAssets(siteId);
      if (!pending.length) {
        return {
          cached: 0,
          failed: 0,
          cancelled: false,
          site: this.db.listDocSites(siteId)[0],
        };
      }

      const fetcher = createSiteAssetFetcher(
        this.resolveProxy,
        controller.signal,
      );
      const run = limitActive(downloadSlots);
      let cached = 0;
      let failed = 0;
      let lastEmit = 0;

      const emitThrottled = () => {
        const now = Date.now();
        if (now - lastEmit > 250) {
          lastEmit = now;
          this.onProgress?.(siteId);
        }
      };

      await Promise.all(
        pending.map((item) =>
          run(async () => {
            if (controller.signal.aborted) return;
            try {
              await this.ensureCached(
                { ...item, siteId, mime: null, stamp: null, cached: 0 },
                fetcher,
                1,
                controller.signal,
              );
              cached++;
              emitThrottled();
            } catch (error) {
              if (controller.signal.aborted) return;
              if (isPermanentAssetError(error)) {
                this.db.markSiteAssetUnavailable(siteId, item.stored);
                emitThrottled();
              }
              failed++;
            }
          }),
        ),
      );

      this.onProgress?.(siteId);
      return {
        cached,
        failed,
        cancelled: controller.signal.aborted,
        site: this.db.listDocSites(siteId)[0],
      };
    })().finally(() => {
      this.activeJobs.delete(siteId);
    });

    this.activeJobs.set(siteId, { controller, promise });
    return promise;
  }

  isCachingSite(siteId: string): boolean {
    return this.activeJobs.has(siteId);
  }

  async cancelSiteCache(siteId: string, maxDrainMs?: number): Promise<void> {
    const active = this.activeJobs.get(siteId);
    const waits: Promise<unknown>[] = [];
    if (active) {
      active.controller.abort(new Error("已取消缓存图片"));
      waits.push(active.promise.catch(() => {}));
    }
    const inflightSet = this.inflightBySite.get(siteId);
    if (inflightSet?.size) {
      waits.push(Promise.allSettled([...inflightSet]));
    }
    if (!waits.length) return;
    const drain = Promise.allSettled(waits);
    if (typeof maxDrainMs === "number" && maxDrainMs > 0) {
      await Promise.race([
        drain,
        new Promise<void>((resolve) => setTimeout(resolve, maxDrainMs)),
      ]);
      return;
    }
    await drain;
  }

  cancelAll(): void {
    for (const active of this.activeJobs.values()) {
      active.controller.abort(new Error("应用正在退出"));
    }
  }
}
