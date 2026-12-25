import { REVTOO_USER_ID_PLACEHOLDER, TOROX_CLICK_URL_SENTINEL } from "./constants";

/**
 * Client-side per-user tracking for offer click URLs.
 *
 * OGAds (`ogads`) click links are cached and shared across all users, so they
 * don't carry a per-user subid. We append the internal user id as `aff_sub4`
 * at click time.
 *
 * Affike (`affike`) returns no direct click URL at all — the redirect is built
 * fresh per user from the offer's external id + user id (NOT by appending a
 * param to an existing URL).
 *
 * AdswedMedia (`adswedmedia`) and Revtoo (`revtoo`) embed a literal placeholder
 * string in every cached offer URL. We replace it with the real user id here
 * via simple substring substitution.
 *
 * AdBlueMedia (`adbluemedia`) uses a global postback URL with s1 as the user
 * identifier. We replace or append s1=userId in the click URL so postbacks
 * can credit the correct user.
 *
 * Torox (`torox`) click URLs must be generated per-user at click time via the
 * Torox Partner API. The cached offer stores a sentinel `torox://campaign/{id}`.
 * This is handled by getToroxClickUrl server function in useOfferActions, NOT here.
 *
 * Other providers' URLs are returned unchanged.
 */
export function appendAffSub4(
  url: string | null | undefined,
  providerSlug: string | null | undefined,
  userId: string | null | undefined,
  externalOfferId?: string | null,
): string | null {
  // SAFETY: Quest tokens must NEVER be used in normal offer clicks
  // Quest tokens (format: "q_" + random chars) are only for quest-specific offer opens
  // Survey task tokens (format: "st_" + random chars) are only for survey task opens
  if (userId?.startsWith("q_") || userId?.startsWith("st_")) {
    console.error(`[click-url] Quest/survey token blocked in normal offer click: ${userId.slice(0, 10)}...`);
    return null;
  }

  // Torox: sentinel pattern, handled in useOfferActions via getToroxClickUrl
  if (providerSlug === "torox") {
    // This function should never be called with torox URLs in production,
    // but return null to be safe (prevents opening sentinel in browser)
    if (url?.startsWith(TOROX_CLICK_URL_SENTINEL)) return null;
    return url ?? null;
  }

  // Affike: construct the full track/click URL from scratch.
  if (providerSlug === "affike") {
    if (!userId || !externalOfferId) return null;
    const oid = encodeURIComponent(externalOfferId);
    const cid = encodeURIComponent(userId);
    return `https://affike.com/track/click?offer_id=${oid}&click_id=${cid}`;
  }

  // AdBlueMedia: attach user UUID as s1 parameter for global postback tracking
  if (providerSlug === "adbluemedia") {
    if (!url) return null;
    if (!userId) return url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.set("s1", userId);
      return parsed.toString();
    } catch {
      // Fallback: append s1 if URL parsing fails
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}s1=${encodeURIComponent(userId)}`;
    }
  }

  // AdswedMedia: the click URL carries a literal "USER_ID_HERE" placeholder that
  // must be replaced with the internal user id (simple substring substitution).
  if (providerSlug === "adswedmedia") {
    if (!url) return null;
    if (!userId) return url;
    return url.split("USER_ID_HERE").join(userId);
  }

  // Revtoo: the click URL carries REVTOO_USER_ID_PLACEHOLDER (embedded at sync
  // time because the feed runs per-country and is shared across all users).
  // Replace it with the real user id via the same substring-substitution pattern.
  if (providerSlug === "revtoo") {
    if (!url) return null;
    if (!userId) return url;
    return url.split(REVTOO_USER_ID_PLACEHOLDER).join(userId);
  }

  // GemiAd: the click URL carries [USER_ID] placeholder (embedded at sync time).
  // Replace it with the real user id via substring substitution.
  if (providerSlug === "gemiad") {
    if (!url) return null;
    if (!userId) return url;
    return url.split("[USER_ID]").join(userId);
  }

  // Playtime: the click URL carries the literal {clickId} placeholder (kept at sync time).
  // The user id comes back as `user_id` in the postback.
  if (providerSlug === "playtime") {
    if (!url) return null;
    if (!userId) return url;
    return url.split("{clickId}").join(encodeURIComponent(userId));
  }
  // CPAlead: append subid={userId}&subid2=feed for feed offers
  // (wall offers use subid2=wall, but those go through SDK wall path, not this function)
  if (providerSlug === "cpalead") {
    if (!url) return null;
    if (!userId) return url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.set("subid", userId);
      parsed.searchParams.set("subid2", "feed");
      return parsed.toString();
    } catch {
      // Fallback: append params if URL parsing fails
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}subid=${encodeURIComponent(userId)}&subid2=feed`;
    }
  }

  if (!url) return null;
  if (providerSlug !== "ogads" || !userId) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("aff_sub4", userId);
    return parsed.toString();
  } catch {
    // Fall back to a plain query-string append if the URL can't be parsed.
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}aff_sub4=${encodeURIComponent(userId)}`;
  }
}
