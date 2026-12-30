/**
 * Feeds that choose offers by the VIEWER's IP (they have no country field or parameter).
 *
 * AdBlueMedia: called without a viewer IP it answers for the caller's own location (our US server), and
 * those US offers were stored as the requested country (e.g. shown to users in India). Such a provider
 * is therefore only refreshed with a real viewer IP, and only cache entries fetched that way are shown.
 */
const VIEWER_GEO_PROVIDERS = new Set(["adbluemedia"]);

export function needsViewerIp(slug: string | null | undefined): boolean {
  return Boolean(slug && VIEWER_GEO_PROVIDERS.has(slug));
}

/** For viewer-geo providers keep only entries marked `geo` (fetched with a viewer IP). */
export function usableCachedOffers<T extends { geo?: boolean }>(slug: string, list: T[]): T[] {
  return needsViewerIp(slug) ? list.filter((o) => o.geo === true) : list;
}
