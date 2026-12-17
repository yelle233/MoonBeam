import type { LibraryDatabase } from "../db";
import type { DocSite, SiteImportActivity } from "../../shared/types";
import type { SiteProfile } from "../../shared/plugins";
import {
  importDocSiteCore,
  resyncDocSiteCore,
} from "../../shared/sites/docSiteEngine";
import type { SiteRenderFn, SiteSource } from "../../shared/sites/platform";
import type { ProxyResolver } from "./siteConnection";
import { httpSiteSource } from "./siteSource";
import { nodeSitePlatform } from "./nodeSitePlatform";
import { createNodeSiteStore } from "./nodeSiteStore";

type ReportActivity = (activity: SiteImportActivity) => void;

/** Import or resume the initial snapshot; never overwrite already published pages. */
export async function importDocSite(
  source: SiteSource,
  archiveRoot: string,
  db: LibraryDatabase,
  progress?: (site: DocSite) => void,
  activity?: ReportActivity,
  signal?: AbortSignal,
  options?: { profiles?: SiteProfile[]; renderPage?: SiteRenderFn; lazyAssets?: boolean },
) {
  return importDocSiteCore(source, createNodeSiteStore(archiveRoot, db), nodeSitePlatform, {
    ...options, progress, activity, signal,
  });
}

export async function resyncDocSite(
  siteId: string,
  archiveRoot: string,
  db: LibraryDatabase,
  options: {
    resolveProxy?: ProxyResolver;
    signal?: AbortSignal;
    checkCancel?: () => void;
    onPrepared?: (page: string) => void;
    profiles?: SiteProfile[];
    renderPage?: SiteRenderFn;
    lazyAssets?: boolean;
  } = {},
) {
  const { resolveProxy, ...core } = options;
  return resyncDocSiteCore(
    siteId,
    (root) => httpSiteSource(root, resolveProxy, options.signal),
    createNodeSiteStore(archiveRoot, db),
    nodeSitePlatform,
    core,
  );
}
