import { normalizeDevices } from "../normalize-devices";
import type { NormalizedOffer, OfferCategory, OfferProviderAdapter } from "../provider-types";

/**
 * Playtime Ads Offers API adapter (feed). The provider row is created DISABLED and must stay
 * disabled until Playtime support confirms the API-callback (callback_type=1) signature formula:
 * until then those callbacks are never credited, so users would complete offers and not be paid.
 *
 * API (docs.playtimeads.com/api-integration/authentication.md):
 *   GET https://api.playtimeads.com/Api/Offers
 *   headers AppKey / AppSecretKey  (env PLAYTIME_API_APP_KEY / PLAYTIME_API_SECRET_KEY, never stored in the DB)
 *   response { total_offers, total_page, page, limit, Offers: [ { campaignId, totalPayout, status, campaignName,
 *     description(html), app{title,logo,bannerImage}, currency{name}, payoutEvents[{event,eventTitle,payoutAmount}],
 *     targeting{os, countries[{iso}]}, tracking{clickUrl} } ] }
 *
 * The docs do not document page/limit request parameters, so only the first page is requested. If the
 * response says there are more pages we say so in the error log instead of guessing parameters.
 *
 * clickUrl keeps the literal `{clickId}` placeholder (replaced with the user id at click time, see
 * click-url.ts). Every other macro ({gaid}, {sub1}..{sub10}) is emptied at sync time.
 */
const API_URL = "https://api.playtimeads.com/Api/Offers";
const CLICK_ID = "{clickId}";

type PlaytimeEvent = { event?: string; eventTitle?: string; eventDesc?: string; payoutAmount?: number | string };
type PlaytimeOffer = {
  campaignId?: string | number;
  totalPayout?: number | string;
  status?: string;
  campaignName?: string;
  description?: string;
  app?: { title?: string; logo?: string; bannerImage?: string; packageName?: string };
  currency?: { name?: string };
  payoutEvents?: PlaytimeEvent[];
  targeting?: { os?: string; countries?: Array<{ iso?: string }> };
  tracking?: { clickUrl?: string };
};
type PlaytimeResponse = { total_page?: number; page?: number; Offers?: PlaytimeOffer[] };

const stripHtml = (v: string) => v.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();

/** Keep {clickId}, empty every other {macro}. */
export function cleanPlaytimeClickUrl(url: string): string {
  return url.replace(/\{([^}]+)\}/g, (m, name: string) => (name === "clickId" ? CLICK_ID : ""));
}

function mapCategory(offer: PlaytimeOffer): OfferCategory | null {
  const hasPackage = Boolean(offer.app?.packageName);
  return hasPackage ? "Games" : "App Install";
}

export const playtimeAdapter: OfferProviderAdapter = {
  slug: "playtime",
  providerType: "cpa",
  validateConfig() {
    if (!process.env["PLAYTIME_API_APP_KEY"] || !process.env["PLAYTIME_API_SECRET_KEY"]) {
      return "PLAYTIME_API_APP_KEY / PLAYTIME_API_SECRET_KEY are not configured.";
    }
    return null;
  },
  async fetchOffers(_provider, context) {
    const appKey = process.env["PLAYTIME_API_APP_KEY"];
    const secret = process.env["PLAYTIME_API_SECRET_KEY"];
    if (!appKey || !secret) throw new Error("Playtime API keys are not configured.");

    let response: Response;
    try {
      response = await fetch(API_URL, {
        headers: { AppKey: appKey, AppSecretKey: secret, Accept: "application/json" },
        signal: AbortSignal.timeout(context?.fetchTimeoutMs ?? 15000),
      });
    } catch (err) {
      throw new Error(`Playtime fetch failed: ${err instanceof Error ? err.message : "network error"}`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("Playtime authentication failed. Check PLAYTIME_API_APP_KEY / PLAYTIME_API_SECRET_KEY.");
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`Playtime API error (${response.status}): ${text.slice(0, 200)}`);
    let body: PlaytimeResponse;
    try {
      body = JSON.parse(text) as PlaytimeResponse;
    } catch {
      throw new Error(`Playtime returned non-JSON: ${text.slice(0, 200)}`);
    }
    const raw = Array.isArray(body.Offers) ? body.Offers : [];
    if (typeof body.total_page === "number" && body.total_page > 1) {
      console.warn(`[playtime] API reports ${body.total_page} pages; only page 1 was fetched (page params are undocumented)`);
    }

    const userCountry = context?.country?.toUpperCase() ?? null;
    const seen = new Set<string>();
    const offers: NormalizedOffer[] = [];
    for (const item of raw) {
      if (!item.campaignId) continue;
      const id = String(item.campaignId);
      if (seen.has(id)) continue;
      // paused = cap reached / temporarily unavailable
      if ((item.status ?? "active").toLowerCase() !== "active") continue;
      // Payout must be USD, otherwise the revenue share maths would be wrong.
      if (item.currency?.name && item.currency.name.toUpperCase() !== "USD") continue;
      const payout = Number.parseFloat(String(item.totalPayout ?? "")) || 0;
      const title = (item.campaignName ?? item.app?.title ?? "").trim();
      const clickRaw = String(item.tracking?.clickUrl ?? "").trim();
      if (payout <= 0 || !title || !clickRaw || !clickRaw.includes(CLICK_ID)) continue;

      const countries = (item.targeting?.countries ?? [])
        .map((c) => String(c.iso ?? "").trim().toUpperCase())
        .filter(Boolean);
      if (userCountry && countries.length > 0 && !countries.includes(userCountry)) continue;

      seen.add(id);
      const stepRewards = (item.payoutEvents ?? [])
        .map((e) => ({
          step: stripHtml(String(e.eventTitle ?? e.event ?? "")),
          reward: Number.parseFloat(String(e.payoutAmount ?? "")) || 0,
        }))
        .filter((s) => s.step && s.reward > 0);

      offers.push({
        externalOfferId: id,
        title: stripHtml(title),
        description: stripHtml(item.description ?? ""),
        icon: String(item.app?.logo ?? item.app?.bannerImage ?? "").trim(),
        clickUrl: cleanPlaytimeClickUrl(clickRaw),
        networkPayout: payout,
        countries,
        devices: normalizeDevices(item.targeting?.os ? [item.targeting.os] : []),
        category: mapCategory(item),
        ...(stepRewards.length > 0 ? { stepRewards } : {}),
        raw: item,
      });
    }
    return offers;
  },
};
