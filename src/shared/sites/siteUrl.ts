import { sha256Hex } from './platform'

export const encodePath = (p: string) =>
  p.split("/").map(encodeURIComponent).join("/");
export function safePath(url: URL) {
  // Encoded separators (including double encoding) are interpreted differently by static servers.
  return (
    !/%(?:2f|5c|25|00)/i.test(url.pathname) &&
    !/[\\\x00-\x1f]/.test(decodeURIComponent(url.pathname))
  );
}
export function inScope(root: URL, url: URL) {
  return (
    url.origin === root.origin &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith(root.pathname) &&
    safePath(url)
  );
}
export function relativePath(root: URL, url: URL) {
  return (
    decodeURIComponent(url.pathname.slice(root.pathname.length)) +
    (url.pathname.endsWith("/") ? "index.html" : "")
  );
}
export function resolveSiteRef(root: URL, page: string, href: string) {
  try {
    const url = new URL(href, new URL(encodePath(page), root));
    return inScope(root, url)
      ? {
          relative: relativePath(root, url),
          fragment: decodeURIComponent(url.hash.slice(1)),
        }
      : null;
  } catch {
    return null;
  }
}

// Keep forward links stable when a sitemap candidate leaves and later rejoins the scope.
export function scopedPageId(siteId: string, path: string) {
  return sha256Hex(`${siteId}\0${path}`);
}
