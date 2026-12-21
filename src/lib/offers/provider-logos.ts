/**
 * Provider logo shown when an offer has no image. Files live in public/images/providers/.
 * Only slugs with a real file are listed; others fall back to the gift icon.
 * (No logo yet for: adbluemedia, adswedmedia, affike, cpalead, gemiad, ogads, revtoo, torox.)
 */
const PROVIDER_LOGOS: Record<string, string> = {
  cpxresearch: "/images/providers/cpxresearch.png",
  theoremreach: "/images/providers/theoremreach.png",
  timewall: "/images/providers/timewall.png",
};

export function providerLogoUrl(slug: string | null | undefined): string | null {
  return slug ? (PROVIDER_LOGOS[slug.toLowerCase()] ?? null) : null;
}
