/// <reference types="electron-vite/node" />
import { waitWithSignal } from "./importConcurrency";
import createWorker from "./importWorker?nodeWorker";
import type { DocSite, SiteImportActivity } from "../../shared/types";
import type { SiteProfile } from "../../shared/plugins";
import type { ProxyResolver } from "./siteConnection";
import type { SiteRenderFn } from "./siteSource";
import type { AppPaths } from "../paths";

// A single writer prepares archives; rendering and user notes continue on the main connection.
let pending = Promise.resolve();
let activeWriters = 0;
const syncs = new Map<string, Int32Array>();
function enqueue(
  paths: AppPaths,
  task:
    | { deleteSiteId: string }
    | { directory: string; profiles?: SiteProfile[] }
    | { url: string; profiles?: SiteProfile[]; lazyAssets?: boolean }
    | { siteId: string; cancel: SharedArrayBuffer; profiles?: SiteProfile[] },
  resolveProxy?: ProxyResolver,
  progress?: (site: DocSite) => void,
  activity?: (event: SiteImportActivity) => void,
  signal?: AbortSignal,
  renderPage?: SiteRenderFn,
) {
  const previous = pending;
  activeWriters++;
  const result = waitWithSignal(previous, signal).then(
    () =>
      new Promise<string>((resolve, reject) => {
        signal?.throwIfAborted();
        const worker = createWorker({
          transferList: signal ? [signal] : [],
          workerData: {
            ...task,
            signal,
            archiveRoot: paths.rootDir,
            dbPath: paths.dbPath,
          },
        });
        worker.on("message", (msg) => {
          if (msg.resolveProxy && resolveProxy) {
            void resolveProxy(msg.resolveProxy).then(
              route => worker.postMessage({ route }),
              error => worker.postMessage({ error: String(error) }),
            );
          } else if (msg.renderPage) {
            if (!renderPage) {
              worker.postMessage({ renderId: msg.renderId, renderError: "当前环境不支持浏览器沙箱渲染" });
              return;
            }
            void renderPage(msg.renderPage).then(
              renderResult => worker.postMessage({ renderId: msg.renderId, renderResult }),
              error => worker.postMessage({ renderId: msg.renderId, renderError: String(error?.message ?? error) }),
            );
          } else if (msg.progress) progress?.(msg.progress);
          else if (msg.activity) activity?.(msg.activity);
          else if (msg.cancelled && signal?.aborted) reject(signal.reason);
          else if (msg.id) resolve(msg.id);
          else reject(new Error(msg.error));
        });
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("文档站任务意外结束")));
      }),
  );
  // Cancelling a queued item must not let the following item jump the active writer.
  const settled = result.finally(() => {
    activeWriters = Math.max(0, activeWriters - 1);
  });
  pending = Promise.allSettled([previous, settled]).then(() => {});
  return result;
}
// Use the same serial worker queue: deletion cannot race an import/resync or block the Electron UI.
export function deleteSite(siteId: string, paths: AppPaths) {
  return enqueue(paths, { deleteSiteId: siteId });
}
export async function waitForSiteWriters(): Promise<void> {
  if (activeWriters === 0) return;
  await pending;
}
export function importSiteSource(
  source: { directory: string } | { url: string },
  paths: AppPaths,
  progress: (site: DocSite) => void,
  resolveProxy: ProxyResolver,
  activity?: (event: SiteImportActivity) => void,
  signal?: AbortSignal,
  options?: { profiles?: SiteProfile[]; renderPage?: SiteRenderFn; lazyAssets?: boolean },
) {
  return enqueue(
    paths,
    { ...source, profiles: options?.profiles, ...(options?.lazyAssets !== undefined ? { lazyAssets: options.lazyAssets } : {}) },
    resolveProxy,
    progress,
    activity,
    signal,
    options?.renderPage,
  );
}
export async function resyncSite(
  siteId: string,
  paths: AppPaths,
  resolveProxy: ProxyResolver,
  options?: { profiles?: SiteProfile[]; renderPage?: SiteRenderFn },
) {
  if (syncs.has(siteId)) throw new Error("该站点正在同步");
  const cancel = new SharedArrayBuffer(4);
  syncs.set(siteId, new Int32Array(cancel));
  try {
    return await enqueue(
      paths,
      { siteId, cancel, profiles: options?.profiles },
      resolveProxy,
      undefined,
      undefined,
      undefined,
      options?.renderPage,
    );
  } finally {
    syncs.delete(siteId);
  }
}
export function cancelSiteSync(siteId: string) {
  const flag = syncs.get(siteId);
  if (flag) Atomics.store(flag, 0, 1);
}
