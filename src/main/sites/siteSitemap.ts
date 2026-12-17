import { readSitemapUrls as readSitemapUrlsCore } from "../../shared/sites/siteSitemap";
import type { SiteSource } from "../../shared/sites/platform";
import { nodeSitePlatform } from "./nodeSitePlatform";

export function readSitemapUrls(
  source: SiteSource,
  checkCancel?: () => void,
  childUrl?: string,
  depth = 0,
): Promise<string[]> {
  return readSitemapUrlsCore(source, nodeSitePlatform, checkCancel, childUrl, depth);
}
