import type { NormalizedOffer, OfferProviderAdapter, OfferCategory } from "../provider-types";
import { normalizeDevices } from "../normalize-devices";
import { countryNameToIso } from "../country-names";

/**
 * AdswedMedia multi-offer feed adapter.
 * Endpoint: https://adswedmedia.com/api/v1/offers?site_key={site_key}&site_secret={site_secret}
 * (site_key / site_secret are server-side env vars).
 *
 * Response shape:
 *   { success, offers: { data: [{ id, title, description, image, payout,
 *                                 categories, countries, devices, url, events }] } }
 *
 * Rate limit: max 20 requests per 60 minutes — enforced by an in-process
 * sliding-window guard below so the sync/cron cannot exceed it.
 *
 * NOTE on per-user tracking: the `url` contains the literal placeholder
 * "USER_ID_HERE" (and the site's PUBLIC-KEY is already filled in). The internal
 * user id is substituted at click time in the UI (click-url.ts) — NOT here.
 */
const FEED_URL = "https://adswedmedia.com/api/v1/offers";
const IMAGE_PREFIX = "https://adswedmedia.com/asset/images/offers/";

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60 * 60 * 1000; // 60 minutes
const callTimestamps: number[] = [];

// Track unknown country names to avoid duplicate warnings
const warnedCountryNames = new Set<string>();
const pendingUnknownCountries: string[] = [];

function flushUnknownCountries() {
  if (!pendingUnknownCountries.length) return;
  const names = pendingUnknownCountries.splice(0);
  console.warn(`[AdswedMedia] ${names.length} unknown country name(s): ${names.slice(0, 20).join(", ")}${names.length > 20 ? ", ..." : ""}`);
}

/** Exported for tests. */
export { mapCountryNameToIso as adswedCountryNameToIso };

/** Sliding-window guard: throws before exceeding 20 calls / 60 minutes. */
function enforceRateLimit() {
  const now = Date.now();
  while (callTimestamps.length && now - callTimestamps[0]! > RATE_WINDOW_MS) {
    callTimestamps.shift();
  }
  if (callTimestamps.length >= RATE_LIMIT) {
    throw new Error("AdswedMedia rate limit reached (max 20 requests per 60 minutes).");
  }
  callTimestamps.push(now);
}

type AdswedMediaOffer = {
  id?: string | number;
  title?: string;
  description?: string;
  image?: string;
  payout?: number | string;
  categories?: string[] | string | null;
  countries?: string[] | string | null;
  devices?: string[] | string | null;
  url?: string;
  events?: unknown;
};

type AdswedMediaResponse = {
  success?: boolean;
  // Live API returns a flat array; the documented shape nests under `data`.
  offers?: AdswedMediaOffer[] | { data?: AdswedMediaOffer[] };
};

/** "All" → ["all"]; a real array is passed through; anything else → []. */
function normalizeList(value: string[] | string | null | undefined): string[] {
  if (typeof value === "string") return value.trim().toLowerCase() === "all" ? ["all"] : [];
  return Array.isArray(value) ? value : [];
}

/**
 * Map AdswedMedia country names to ISO 3166-1 alpha-2 codes.
 * AdswedMedia uses full country names (lowercase) like "united states", "canada".
 */
function mapCountryNameToIso(countryName: string): string | null {
  const normalized = countryName.toLowerCase().trim();
  
  // Common country name mappings
  const countryMap: Record<string, string> = {
    "united states": "US",
    "canada": "CA",
    "united kingdom": "GB",
    "australia": "AU",
    "germany": "DE",
    "france": "FR",
    "spain": "ES",
    "italy": "IT",
    "netherlands": "NL",
    "the netherlands": "NL",
    "belgium": "BE",
    "switzerland": "CH",
    "austria": "AT",
    "sweden": "SE",
    "norway": "NO",
    "denmark": "DK",
    "finland": "FI",
    "poland": "PL",
    "czech republic": "CZ",
    "portugal": "PT",
    "greece": "GR",
    "ireland": "IE",
    "new zealand": "NZ",
    "india": "IN",
    "brazil": "BR",
    "mexico": "MX",
    "japan": "JP",
    "south korea": "KR",
    "china": "CN",
    "singapore": "SG",
    "hong kong": "HK",
    "philippines": "PH",
    "thailand": "TH",
    "vietnam": "VN",
    "indonesia": "ID",
    "malaysia": "MY",
    "bangladesh": "BD",
    "pakistan": "PK",
    "south africa": "ZA",
    "egypt": "EG",
    "nigeria": "NG",
    "kenya": "KE",
    "argentina": "AR",
    "chile": "CL",
    "colombia": "CO",
    "peru": "PE",
    "venezuela": "VE",
    "turkey": "TR",
    "israel": "IL",
    "saudi arabia": "SA",
    "uae": "AE",
    "united arab emirates": "AE",
    "qatar": "QA",
    "kuwait": "KW",
    "romania": "RO",
    "hungary": "HU",
    "bulgaria": "BG",
    "croatia": "HR",
    "slovakia": "SK",
    "slovenia": "SI",
    "lithuania": "LT",
    "latvia": "LV",
    "estonia": "EE",
    "russia": "RU",
    "uzbekistan": "UZ",
    "tajikistan": "TJ",
    "cameroon": "CM",
    "mongolia": "MN",
    "luxembourg": "LU",
  };
  
  return countryMap[normalized] ?? countryNameToIso(normalized);
}

/**
 * Normalize AdswedMedia countries array: convert country names to ISO codes.
 * Returns ["all"] for "all", empty array for unknowns, or ISO codes array.
 */
function normalizeCountries(value: string[] | string | null | undefined): string[] {
  const list = normalizeList(value);
  if (list.length === 0) return [];
  if (list[0] === "all") return ["all"];
  
  // Map country names to ISO codes
  const isoCodes: string[] = [];
  for (const countryName of list) {
    const iso = mapCountryNameToIso(countryName);
    if (iso) {
      isoCodes.push(iso);
    } else if (!warnedCountryNames.has(countryName)) {
      // Unknown names are collected and logged as ONE line per fetch (see flushUnknownCountries),
      // instead of one log line per name (which produced ~200 lines per instance).
      warnedCountryNames.add(countryName);
      pendingUnknownCountries.push(countryName);
    }
  }

  return isoCodes;
}

// Part 2 B4: Removed local normalizeDevices - using shared function

/**
 * Part 2 C8: AdswedMedia category mapping
 * Validate and map AdswedMedia category to valid OfferCategory.
 * Only returns categories that are in OFFER_CATEGORIES, otherwise null.
 */
function mapCategory(raw: string | undefined | null): import("../provider-types").OfferCategory | null {
  if (!raw) return null;
  
  const VALID_CATEGORIES = [
    "App Install",
    "Trial",
    "Deals",
    "Survey",
    "Games",
    "Link Locker",
    "Shortlink",
  ];
  
  // Check exact match (case-sensitive)
  if (VALID_CATEGORIES.includes(raw)) {
    return raw as import("../provider-types").OfferCategory;
  }
  
  return null;
}

export const adswedMediaAdapter: OfferProviderAdapter = {
  slug: "adswedmedia",
  providerType: "cpa",

  validateConfig(config) {
    if (!process.env["ADSWEDMEDIA_SITE_KEY"] || !process.env["ADSWEDMEDIA_SITE_SECRET"]) {
      return "ADSWEDMEDIA_SITE_KEY and ADSWEDMEDIA_SITE_SECRET must be configured on the server.";
    }
    return null;
  },

  async fetchOffers(_provider, context) {
    const siteKey = process.env["ADSWEDMEDIA_SITE_KEY"];
    const siteSecret = process.env["ADSWEDMEDIA_SITE_SECRET"];
    if (!siteKey || !siteSecret) {
      throw new Error(
        "ADSWEDMEDIA_SITE_KEY and ADSWEDMEDIA_SITE_SECRET must be configured on the server.",
      );
    }

    enforceRateLimit();

    const url = new URL(FEED_URL);
    url.searchParams.set("site_key", siteKey);
    url.searchParams.set("site_secret", siteSecret);

    const response = await fetch(url.toString(), { headers: { Accept: "application/json" } });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`AdswedMedia feed error (${response.status}): ${text.slice(0, 200)}`);
    }

    let parsed: AdswedMediaResponse;
    try {
      parsed = JSON.parse(text) as AdswedMediaResponse;
    } catch {
      throw new Error(`AdswedMedia feed returned non-JSON: ${text.slice(0, 200)}`);
    }

    if (parsed.success === false) {
      throw new Error("AdswedMedia feed returned success=false.");
    }

    // Accept both the live flat-array shape and the documented { offers: { data } } shape.
    const off = parsed.offers;
    const list: AdswedMediaOffer[] = Array.isArray(off)
      ? off
      : Array.isArray((off as { data?: AdswedMediaOffer[] })?.data)
        ? (off as { data: AdswedMediaOffer[] }).data
        : [];
    if (!list.length) throw new Error("AdswedMedia feed returned no offers.");

    const seen = new Set<string>();
    const offers: NormalizedOffer[] = [];

    for (const item of list) {
      const externalOfferId = String(item.id ?? "").trim();
      const title = String(item.title ?? "").trim();
      const clickUrl = String(item.url ?? "").trim();
      if (!externalOfferId || !title || !clickUrl) continue;
      if (seen.has(externalOfferId)) continue;
      seen.add(externalOfferId);

      const categories = Array.isArray(item.categories) ? item.categories : [];

      offers.push({
        externalOfferId,
        title,
        description: String(item.description ?? "").trim(),
        // `image` is a bare filename — prefix with the offers asset path.
        icon: item.image ? `${IMAGE_PREFIX}${item.image}` : "gift",
        // The site PUBLIC-KEY is a static constant, substituted here (server-side,
        // where the site key env exists). The per-user "USER_ID_HERE" placeholder
        // is substituted at click time in click-url.ts.
        clickUrl: clickUrl.split("PUBLIC-KEY").join(siteKey),
        networkPayout:
          typeof item.payout === "number"
            ? item.payout
            : Number.parseFloat(String(item.payout ?? "")) || 0,
        countries: normalizeCountries(item.countries),
        devices: normalizeDevices(normalizeList(item.devices)),
        category: mapCategory(categories[0]),
        // Keep the multireward events array untouched for future use.
        raw: item,
      });
    }

    // Geo-filter: keep offers eligible for the requested country.
    // Uses the normalizeList() output already stored in each offer's .countries:
    //   - empty array  → eligible everywhere (normalizeList returns [] for unknown shapes)
    //   - ["all"]      → eligible everywhere (normalizeList maps the string "all" to ["all"])
    //   - ["US","CA"]  → eligible only in those countries
    // If context.country is absent, skip filtering (full catalog fallback).
    flushUnknownCountries();
    if (context?.country) {
      const target = context.country.toUpperCase();
      return offers.filter((o) => {
        const c = o.countries ?? [];
        return (
          c.length === 0 ||
          c.some((code) => code.toUpperCase() === "ALL") ||
          c.some((code) => code.toUpperCase() === target)
        );
      });
    }

    return offers;
  },
};
