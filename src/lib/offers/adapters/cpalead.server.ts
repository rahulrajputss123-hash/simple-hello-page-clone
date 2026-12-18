import type { NormalizedOffer, OfferCategory, OfferProviderAdapter } from "../provider-types";
import { normalizeDevices } from "../normalize-devices";

/**
 * CPAlead Offer Feed adapter (CPA network).
 * 
 * API: GET https://www.cpalead.com/api/offers?id={PUBLISHER_ID}&type=cpa,cpi,cpe
 * Types: cpa,cpi,cpe (skip CPT per requirements)
 * 
 * Response: JSON array of offers
 * Shape: { campaign_id, campaign_name, campaign_description, payout (USD), 
 *          countries[], os[], icon, creative, link, category, epc }
 * 
 * Security:
 * - PUBLISHER_ID is public (included in URL)
 * - Postback password (CPALEAD_POSTBACK_PASSWORD) protects conversion endpoints
 * 
 * Click URLs: Append subid={userId}&subid2=feed at click time (see click-url.ts)
 * Wall offers use subid2=wall instead to route postbacks correctly
 * 
 * Gambling Exclusion:
 * - sync_config.exclude_gambling (default true)
 * - Skips offers with "casino", "gambling", "betting", or "poker" in category
 */

const API_BASE = "https://www.cpalead.com/api/offers";

type CPAleadOffer = {
  id?: string | number;
  title?: string;
  description?: string;
  long_description?: string;
  conversion?: string;
  amount?: string | number;
  payout?: string | number; // Legacy fallback
  payout_currency?: string;
  payout_type?: string;
  country?: string[] | string;
  countries?: string[] | string;
  device?: string[] | string;
  devices?: string[] | string;
  icon?: string;
  image?: string;
  link?: string;
  creatives?: { url?: string };
  category?: string;
  epc?: string | number;
  cvr?: string | number;
  instructions?: string;
};

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, "").trim();
}

/**
 * Parse CPAlead countries: comma-separated string or array.
 * Empty or "ALL" = everywhere.
 */
function parseCountries(countries: string[] | string | undefined): string[] {
  if (!countries) return [];
  
  if (typeof countries === "string") {
    const str = countries.trim().toUpperCase();
    if (!str || str === "ALL") return [];
    
    return str
      .split(",")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
  }
  
  // Array format
  return (countries as string[])
    .map((c) => String(c).trim().toUpperCase())
    .filter((c) => c.length > 0);
}

/**
 * Parse CPAlead os field: comma-separated string or array.
 * Maps to our normalized device format.
 */
function parseOs(os: string[] | string | undefined): string[] {
  if (!os) return [];
  
  if (typeof os === "string") {
    const str = os.trim();
    if (!str) return [];
    
    return str
      .split(",")
      .map((o) => o.trim())
      .filter((o) => o.length > 0);
  }
  
  return (os as string[]).map((o) => String(o).trim()).filter((o) => o.length > 0);
}

/**
 * Map CPAlead category to OfferCategory.
 * Per requirements: map common categories, exclude gambling.
 */
function mapCategory(cpalCategory: string | undefined): OfferCategory | null {
  if (!cpalCategory) return null;
  
  const lower = cpalCategory.toLowerCase();
  
  // Skip gambling categories
  if (lower.includes("casino") || lower.includes("gambling") || 
      lower.includes("betting") || lower.includes("poker")) {
    return null;
  }
  
  // Survey categories
  if (lower.includes("survey")) {
    return "Survey";
  }
  
  // Gaming categories
  if (lower.includes("game") || lower.includes("gaming")) {
    return "Games";
  }
  
  // App Install (mobile)
  if (lower.includes("mobile") || lower.includes("app")) {
    return "App Install";
  }
  
  // Trial/signup offers
  if (lower.includes("trial") || lower.includes("signup") || 
      lower.includes("registration")) {
    return "Trial";
  }
  
  // Deals/shopping
  if (lower.includes("deal") || lower.includes("shopping") || 
      lower.includes("ecommerce")) {
    return "Deals";
  }
  
  return null;
}

/**
 * Check if offer should be excluded due to gambling content.
 */
function isGamblingOffer(category: string | undefined): boolean {
  if (!category) return false;
  
  const lower = category.toLowerCase();
  return (
    lower.includes("casino") ||
    lower.includes("gambling") ||
    lower.includes("betting") ||
    lower.includes("poker")
  );
}

export const cpaLeadAdapter: OfferProviderAdapter = {
  slug: "cpalead",
  providerType: "cpa",

  validateConfig(config) {
    const publisherId = process.env["CPALEAD_PUBLISHER_ID"];

    if (!publisherId) {
      return "CPALEAD_PUBLISHER_ID environment variable is not configured.";
    }
    return null;
  },

  async fetchOffers(provider, context) {
    const publisherId = process.env["CPALEAD_PUBLISHER_ID"];
    
    if (!publisherId) {
      throw new Error("CPALEAD_PUBLISHER_ID not configured.");
    }

    // Get exclude_gambling flag (default true)
    const excludeGambling = provider.sync_config?.exclude_gambling ?? true;

    // Request CPA, CPI, and CPE offers (skip CPT per requirements)
    const url = new URL(API_BASE);
    url.searchParams.set("id", publisherId);
    url.searchParams.set("type", "cpa,cpi,cpe");

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json",
        },
      });
    } catch (err) {
      throw new Error(
        `CPAlead fetch failed: ${err instanceof Error ? err.message : "network error"}`,
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error("CPAlead authentication failed. Check CPALEAD_PUBLISHER_ID.");
    }

    if (response.status === 404) {
      throw new Error("CPAlead API endpoint not found.");
    }

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`CPAlead API error (${response.status}): ${text.slice(0, 200)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`CPAlead returned non-JSON: ${text.slice(0, 200)}`);
    }

    // Handle both array response and {offers: [...]} wrapper
    const rawOffers: CPAleadOffer[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { offers?: CPAleadOffer[] })?.offers)
        ? (parsed as { offers: CPAleadOffer[] }).offers
        : [];

    if (!rawOffers.length) {
      const responseType = Array.isArray(parsed) ? "array" : typeof parsed;
      const keys = parsed && typeof parsed === "object" ? Object.keys(parsed).join(", ") : "none";
      throw new Error(
        `CPAlead API returned no offers. Response type: ${responseType}, keys: ${keys}`
      );
    }

    // Track skip reasons for debugging
    const skipReasons = {
      missingId: 0,
      missingName: 0,
      missingUrl: 0,
      invalidPayout: 0,
      gamblingExcluded: 0,
      geoExcluded: 0,
    };

    const seen = new Set<string>();
    const offers: NormalizedOffer[] = [];
    
    // When context is undefined (admin sync), skip geo filtering and return full catalog
    const userCountry = context?.country?.toUpperCase() ?? null;

    for (const item of rawOffers) {
      // Must have id
      if (!item.id) {
        skipReasons.missingId++;
        continue;
      }

      const externalOfferId = String(item.id);
      
      // Must have title
      if (!item.title || !item.title.trim()) {
        skipReasons.missingName++;
        continue;
      }

      // Must have link
      const clickUrl = String(item.link ?? "").trim();
      if (!clickUrl) {
        skipReasons.missingUrl++;
        continue;
      }

      // Must have valid payout (API uses 'amount' field)
      const payout = Number.parseFloat(String(item.amount ?? "")) || 0;
      if (payout <= 0) {
        skipReasons.invalidPayout++;
        continue;
      }

      // Skip duplicates
      if (seen.has(externalOfferId)) continue;
      seen.add(externalOfferId);

      // Exclude gambling offers if configured
      if (excludeGambling && isGamblingOffer(item.category)) {
        skipReasons.gamblingExcluded++;
        continue;
      }

      // Parse countries (try both 'countries' and 'country' fields)
      const countries = parseCountries(item.countries || item.country);
      
      // Filter by user country only if context provided (admin sync gets full catalog)
      if (userCountry && countries.length > 0) {
        if (!countries.includes(userCountry)) {
          skipReasons.geoExcluded++;
          continue;
        }
      }

      // Strip HTML from description
      const description = stripHtml(item.description || item.long_description || "");

      // Use conversion field for requirements, fallback to instructions
      const requirements = item.conversion ? stripHtml(item.conversion) : (item.instructions ? stripHtml(item.instructions) : "");

      // Parse and normalize devices (try both 'devices' and 'device' fields)
      const devices = normalizeDevices(parseOs(item.devices || item.device));

      // Map category
      const category = mapCategory(item.category);

      // Icon: prefer creatives.url, fallback to icon or image fields
      const icon = String(item.creatives?.url ?? item.icon ?? item.image ?? "").trim();

      offers.push({
        externalOfferId,
        title: stripHtml(item.title.trim()),
        description,
        requirements,
        icon,
        // Click URL will have subid and subid2 added at click time
        clickUrl,
        networkPayout: payout,
        countries,
        devices,
        category,
        raw: item,
      });
    }

    if (offers.length === 0) {
      // Provide detailed skip reasons
      const reasons = Object.entries(skipReasons)
        .filter(([_, count]) => count > 0)
        .map(([reason, count]) => `${reason}: ${count}`)
        .join(", ");

      throw new Error(
        `CPAlead API returned ${rawOffers.length} offers but none passed filtering. ` +
        `Skip reasons: ${reasons || "none"}. ` +
        `Config: excludeGambling=${excludeGambling}, userCountry=${userCountry ?? "none"}`
      );
    }

    return offers;
  },
};
