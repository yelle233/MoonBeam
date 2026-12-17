/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { SitePlatform, SiteSource } from "./platform";

const MAX_CHILD_SITEMAPS = 32;

/**
 * Reads sitemap URLs from either a `<urlset>` or a bounded same-origin `<sitemapindex>`.
 */
export async function readSitemapUrls(
  source: SiteSource,
  platform: Pick<SitePlatform, "parseXml" | "decodeUtf8">,
  checkCancel?: () => void,
  childUrl?: string,
  depth = 0,
): Promise<string[]> {
  checkCancel?.();
  const res = await source.readSitemap(childUrl);
  const xml = platform.parseXml(platform.decodeUtf8(res.bytes!));
  const rootName = xml.documentElement?.localName;
  if (rootName === "urlset") {
    const urls: string[] = [];
    for (const loc of xml.querySelectorAll("urlset > url > loc")) {
      const raw = loc.textContent?.trim();
      if (raw && /^https?:\/\//i.test(raw)) urls.push(raw);
    }
    return urls;
  }
  if (rootName === "sitemapindex" && depth === 0) {
    const locs = [...xml.querySelectorAll("sitemapindex > sitemap > loc")]
      .map((el) => el.textContent?.trim() ?? "")
      .filter((raw) => /^https?:\/\//i.test(raw) || raw.endsWith(".xml"))
      .slice(0, MAX_CHILD_SITEMAPS);
    checkCancel?.();
    const groups = await Promise.all(
      locs.map(async (loc) => {
        try {
          return await readSitemapUrls(source, platform, checkCancel, loc, 1);
        } catch (error) {
          if ((error as { code?: string })?.code === "ENOENT") return [];
          throw error;
        }
      }),
    );
    return groups.flat();
  }
  throw new Error("不支持此 sitemap 格式，需要 urlset 或 sitemapindex");
}
