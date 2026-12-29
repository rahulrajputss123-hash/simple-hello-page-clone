/** Canonical origin used in canonical links, Open Graph URLs, JSON-LD and the sitemap. */
export const SITE_URL = "https://cashgpt.in";
export const SITE_NAME = "CashGPT";
export const DEFAULT_OG_IMAGE = `${SITE_URL}/logo-horizontal-light.webp`;

export function absoluteUrl(path: string): string {
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}
