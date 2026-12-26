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

// ---------------------------------------------------------------------------------------------
// Opening an offer link: ONE place that builds the final URL and refuses to open a broken one.
// ---------------------------------------------------------------------------------------------

/**
 * Providers whose click URL must end up carrying the user id (placeholder replaced or sub-id
 * appended). If the final URL does not contain it, the conversion could not be credited, so the
 * link is not opened.
 */
const USER_TRACKED_PROVIDERS = new Set([
  "gemiad",
  "adswedmedia",
  "revtoo",
  "adbluemedia",
  "ogads",
  "affike",
  "cpalead",
  "playtime",
]);

/** Placeholders that must never reach a provider: they mean "the user id was not substituted". */
const UNRESOLVED_PLACEHOLDER = new RegExp(
  [
    "\\[USER_ID\\]", // GemiAd
    "USER_ID_HERE", // AdswedMedia
    REVTOO_USER_ID_PLACEHOLDER, // Revtoo
    "\\{clickId\\}", // Playtime
    "%7BclickId%7D",
    "\\{user_?id\\}",
  ].join("|"),
  "i",
);

export function hasUnresolvedPlaceholder(url: string): boolean {
  return UNRESOLVED_PLACEHOLDER.test(url);
}

export type OfferLinkResult =
  | { ok: true; url: string }
  | { ok: false; reason: "no_user" | "no_url" | "build_failed" | "unresolved_placeholder" | "user_not_in_url" | "invalid_url"; error: string };

const LINK_ERROR = "Could not build your tracking link. Please refresh the page and try again.";

/**
 * Final link for opening an offer, built with appendAffSub4 (same rules as the claim flow).
 * Returns an error (and no URL) when there is no signed-in user, the URL is missing/invalid,
 * a placeholder is still in the URL, or the user id did not make it into a tracked provider's link.
 * Torox sentinel URLs are NOT handled here (they need the Torox server call) and return `build_failed`.
 */
export function resolveOfferClickUrl(input: {
  click_url?: string | null;
  provider_slug?: string | null;
  external_offer_id?: string | null;
  userId?: string | null;
}): OfferLinkResult {
  const userId = input.userId?.trim();
  if (!userId) return { ok: false, reason: "no_user", error: "Please sign in again to open this offer." };

  const provider = input.provider_slug ?? null;
  const rawUrl = input.click_url?.trim() ?? "";
  // Affike builds its link from the external id, every other provider needs the stored URL.
  if (!rawUrl && provider !== "affike") return { ok: false, reason: "no_url", error: "This offer has no link yet." };

  const built = appendAffSub4(rawUrl || null, provider, userId, input.external_offer_id);
  if (!built) return { ok: false, reason: "build_failed", error: LINK_ERROR };
  if (hasUnresolvedPlaceholder(built)) return { ok: false, reason: "unresolved_placeholder", error: LINK_ERROR };

  let parsed: URL;
  try {
    parsed = new URL(built);
  } catch {
    return { ok: false, reason: "invalid_url", error: LINK_ERROR };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "invalid_url", error: LINK_ERROR };
  }
  if (provider && USER_TRACKED_PROVIDERS.has(provider) && !built.includes(userId) && !built.includes(encodeURIComponent(userId))) {
    return { ok: false, reason: "user_not_in_url", error: LINK_ERROR };
  }
  return { ok: true, url: built };
}
