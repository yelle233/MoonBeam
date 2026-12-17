import {
  readPluginSite as readPluginSiteCore,
  type SiteAdapterResult,
} from "../../shared/sites/pluginSite";
import type { SiteProfile } from "../../shared/plugins";
import type { SiteRenderFn, SiteResource, SiteSource } from "../../shared/sites/platform";
import { nodeSitePlatform } from "./nodeSitePlatform";

export { matchPluginProfile, selectProfileBody, type SiteAdapterResult } from "../../shared/sites/pluginSite";

export function readPluginSite(
  source: SiteSource,
  home: Document,
  homeResource: SiteResource,
  profile: SiteProfile,
  checkCancel?: () => void,
  renderPage?: SiteRenderFn,
): Promise<SiteAdapterResult> {
  return readPluginSiteCore(source, home, homeResource, profile, nodeSitePlatform, checkCancel, renderPage);
}
