import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { waitUntil } from "@vercel/functions";

import { classifyCasino, isMultiStepPayload } from "./casino-classifier";
import { computeSectionScores, parseRankStatsPayload, type ScoreInput } from "./section-ranking";
import { getAdapter } from "./registry.server";
import {
  convertImageBatch,
  isOwnStorageUrl,
  loadImageBackfillCandidates,
  materializeInlineOfferImages,
  type ImageConversionCandidate,
} from "./image-upload.server";
import { computeUserReward, type NormalizedOffer, type OfferProvider } from "./provider-types";
import {
  getFeedSettingsImpl,
  readNetworkFeedConfig,
  type FeedSettings,
} from "./feed-settings.server";
import { normalizeCountry } from "./geo.server";
import {
  isProviderAuthFailure,
  ProviderCircuitOpenError,
  ProviderRateLimitedError,
  ProviderTimeoutError,
} from "./provider-errors";
import { OFFER_COMPARE_SELECT, availabilityNeedsWrite, planOfferWrites, stableHash } from "./refresh-diff";
import { isOfferGone, limitKeepingPinned } from "./gone-offers";
import { needsViewerIp, usableCachedOffers } from "./viewer-geo";
import { providerLatestSeen, taskPinnedExternalIds } from "./gone-offers.server";
import { PROVIDER_API_LIMITS, createLocalLimiter, isRateLimitMessage } from "./provider-rate-limits";
import {
  buildSnapshotDetailFields,
  extractDifficulty,
  extractStepsFromRawPayload,
  stripHtml,
  type OfferStep,
} from "./offer-detail-fields";
import {
  feedShuffleSeed,
  networkBucket,
  personalizeFeed,
  personalizeSections,
  type SnapshotOffer,
  type UserClaimRow,
} from "./feed-personalize.server";

/**
 * Geo-targeted network offer cache + Featured Offers assembly.
 *
 * Design:
 *  - Network offers are upserted into `offers` (country-agnostic) so the existing claim flow
 *    keeps working unchanged (claims reference offers.id).
 *  - `offer_feed_cache` records which offer ids are fresh for each (network, country) plus a
 *    last_synced_at / expires_at window so refresh cadence is controlled per country.
 *  - Featured assembly is per user-country: admin-featured manual offers first, then network
 *    offers ranked by (network weight * reward_amount).
 */

// In-memory cache for the inline-assembled (non-user-specific) snapshot list, per country (60s)
type AssembledCacheEntry = {
  offers: SnapshotOffer[];
  expires: number;
};
const _assembledCache = new Map<string, AssembledCacheEntry>();
const ASSEMBLED_CACHE_TTL_MS = 60_000; // 60 seconds

// In-flight promise deduplication for assembleFeaturedImpl
const _assembleInFlight = new Map<string, Promise<SnapshotOffer[]>>();

// In-flight promise deduplication for refreshProviderCountry
const _refreshInFlight = new Map<string, Promise<unknown>>();

/**
 * Clear in-memory feed caches and expire every stored snapshot (stale copy keeps serving until
 * the background rebuild). Called after admin writes; await it so the update is not cut off.
 */
export async function clearAssembledCache(): Promise<void> {
  await invalidateFeedSnapshots();
}

// In-memory TTL cache for enabled providers (60s)
let _enabledProvidersCache: { data: OfferProvider[]; expires: number } | null = null;
const PROVIDERS_CACHE_TTL_MS = 60_000;

type CachedOffer = {
  /** Fetched with a real viewer IP (only meaningful for viewer-geo providers). */
  geo?: boolean;
  id: string;
  externalOfferId: string | null;
  title: string;
  rewardAmount: number;
  networkPayout: number | null;
};

export type { OfferStep };

export type FeaturedOffer = {
  id: string;
  external_offer_id: string | null;
  title: string;
  description: string;
  requirements: string;
  not_allowed: string;
  icon: string;
  image_url: string | null;
  reward_amount: number;
  /**
   * Decorative card badges. Display only — `reward_amount` above remains the
   * figure that is actually credited. See src/lib/offers/display-badge.ts.
   */
  display_price: string | null;
  display_percent: number | null;
  click_url: string | null;
  source: string;
  provider_id: string | null;
  provider_slug: string | null;
  provider_name: string | null;
  devices: string[];
  is_limited_deal: boolean;
  deal_group_id: string | null;
  actual_cost: number | null;
  payout_percentage: number;
  max_payout_cap: number | null;
  payout_mode: "manual" | "manual_proof" | "auto_postback";
  category: string | null;
  tags: ("Hot" | "Trending" | "Easy" | "Popular")[];
  // User-specific claim status (only present when userId provided)
  claim_status?: "started" | "pending" | "approved" | "rejected" | null;
  claim_reject_reason?: string | null;
  // Steps extracted from raw_payload (affike/revtoo/torox/gemiad, for detail page)
  steps?: OfferStep[];
  // Difficulty level (adswedmedia only)
  difficulty?: string;
  /**
   * Feed items only: true when description/requirements/not_allowed/steps/difficulty are complete
   * (nothing was capped), so the detail screen can render from the feed without getOfferById.
   */
  has_detail?: boolean;
  /** Casino/betting offer (18+ chip). Only present when true. */
  is_casino?: boolean;
};

function imageUrlFromIcon(icon: string | null | undefined): string | null {
  return typeof icon === "string" && /^https?:\/\//i.test(icon.trim()) ? icon.trim() : null;
}

// seededShuffle lives in feed-personalize.server.ts (applied per request, not in the snapshot).

/**
 * Casino/betting keyword detection.
 * Returns true if offer matches casino/betting keywords (unless excluded like Hulu).
 */
function isCasinoOffer(title: string, description: string): boolean {
  const text = `${title} ${description}`.toLowerCase();
  
  // Exclusion list (case-insensitive)
  const exclusions = ["hulu"];
  for (const excluded of exclusions) {
    if (text.includes(excluded)) return false;
  }
  
  // Casino/betting keywords (word boundary matching)
  const keywords = [
    "casino", "bet", "betting", "sportsbook", "poker", "slots", "gambl", "wager",
    "roulette", "blackjack", "jackpot", "bingo", "lottery", "spin", "stake", "sweeps",
    "bitsler", "cases\\.gg", "whale\\.io", "originals\\.io", "tooniebet"
  ];
  
  const pattern = new RegExp(`\\b(${keywords.join("|")})`, "i");
  return pattern.test(text);
}

// The dedicated `offers.image_url` column is added by a migration; until that
// migration is applied on a given environment the column may not exist, so we
// detect it once and gracefully fall back to the legacy behaviour (image URL
// stored in `icon`). This keeps the feed working regardless of migration state.
let _offersHasImageUrl: boolean | null = null;
async function offersHasImageUrl(): Promise<boolean> {
  if (_offersHasImageUrl !== null) return _offersHasImageUrl;
  const { error } = await supabaseAdmin.from("offers").select("image_url").limit(1);
  _offersHasImageUrl = !error;
  return _offersHasImageUrl;
}
const imageCol = (has: boolean) => (has ? ", image_url" : "");

// Same idea for the Games/Apps section columns (is_multi_step, is_casino): until the migration is
// applied on an environment the snapshot build keeps working, it just has no sections.
let _offersHasSectionColumns: boolean | null = null;
async function offersHasSectionColumns(): Promise<boolean> {
  if (_offersHasSectionColumns !== null) return _offersHasSectionColumns;
  const { error } = await supabaseAdmin.from("offers").select("is_multi_step, is_casino").limit(1);
  _offersHasSectionColumns = !error;
  return _offersHasSectionColumns;
}
const sectionCols = (has: boolean, withPriority: boolean) =>
  has ? ", is_multi_step, is_casino" + (withPriority ? ", admin_priority" : "") : "";

const DEFAULT_CASINO_BLOCKED_COUNTRIES = ["IN"];

/** app_settings.casino_blocked_countries (JSON array of ISO codes). One read per snapshot rebuild. */
async function loadCasinoBlockedCountries(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("value")
    .eq("key", "casino_blocked_countries")
    .maybeSingle();
  if (error) {
    console.error("[feed-cache] casino_blocked_countries read failed:", error.message);
    return DEFAULT_CASINO_BLOCKED_COUNTRIES;
  }
  const value = (data as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) return DEFAULT_CASINO_BLOCKED_COUNTRIES;
  return value.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
}

/** offer_rank_stats for this country + global in ONE rpc call. Failure = cold start (no stats). */
async function loadRankStats(country: string): Promise<unknown> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any).rpc("get_offer_rank_stats", { p_country: country });
  if (error) {
    console.error("[feed-cache] get_offer_rank_stats failed:", error.message);
    return [];
  }
  return data;
}
function pickImageUrl(o: { image_url?: string | null; icon?: string | null }): string | null {
  return imageUrlFromIcon(o.image_url) ?? imageUrlFromIcon(o.icon);
}

/**
 * Check if an offer has a valid reward amount (> 0).
 * Zero-reward offers should be excluded from user feeds.
 */
function hasValidReward(rewardAmount: number): boolean {
  return !isNaN(rewardAmount) && rewardAmount > 0;
}

/**
 * Check if an offer has a valid image URL.
 * Offers without images should be moved to the bottom of the feed.
 */
function hasValidImage(imageUrl: string | null): boolean {
  if (!imageUrl) return false;
  const trimmed = imageUrl.trim();
  return trimmed.length > 0 && /^https?:\/\//i.test(trimmed);
}

// stripHtml / decodeHtmlEntities / extractStepsFromRawPayload live in ./offer-detail-fields.

const OFFER_CATEGORIES = [
  "App Install",
  "Trial",
  "Deals",
  "Survey",
  "Games",
  "Link Locker",
  "Shortlink",
] as const;

function offerRowFromNormalized(provider: OfferProvider, offer: NormalizedOffer, seenAt: string) {
  const share = offer.revenueShare ?? provider.default_revenue_share;
  
  // Validate and write category only if it's valid
  const category = offer.category && OFFER_CATEGORIES.includes(offer.category as any)
    ? offer.category
    : null;
  
  // NOTE: countries/is_featured/sort_order/expires_at are intentionally omitted so an
  // existing offer row (possibly curated by an admin) is not clobbered on conflict update.
  // devices and category ARE written now that they're normalized, but manual flags are
  // respected (see refreshProviderCountry where manual overrides are stripped).
  return {
    source: "network",
    provider_id: provider.id,
    external_offer_id: offer.externalOfferId,
    title: offer.title,
    description: offer.description ?? "",
    requirements: offer.requirements ?? "",
    not_allowed: offer.notAllowed ?? "",
    icon: offer.icon ?? "gift",
    click_url: offer.clickUrl,
    network_payout: offer.networkPayout,
    revenue_share: share,
    reward_amount: computeUserReward(offer.networkPayout, share),
    devices: offer.devices ?? [],
    category,
    is_active: true,
    last_seen_at: seenAt,
    raw_payload: (offer.raw ?? null) as never,
    // Section flags (is_casino is stripped for admin-locked rows in refreshProviderCountry).
    is_multi_step: isMultiStepPayload(offer.raw),
    is_casino: classifyCasino(offer.title, offer.description),
  };
}

async function readCacheRow(providerId: string, country: string) {
  const { data } = await supabaseAdmin
    .from("offer_feed_cache")
    .select("offers, expires_at, last_attempt_at, lock_until, consecutive_failures")
    .eq("provider_id", providerId)
    .eq("country", country)
    .maybeSingle();
  return data as
    | {
        offers: unknown;
        expires_at: string;
        last_attempt_at?: string | null;
        lock_until?: string | null;
        consecutive_failures?: number | null;
      }
    | null;
}

/**
 * Update offer_country_availability table after successful feed refresh.
 * Records which offers are available in which countries based on per-offer country data.
 * 
 * Country data sources:
 * - Revtoo: item.countries[] from API
 * - Torox: geos field from API  
 * - OGAds: country field from API
 * - GemiAd: country[] field from API
 * - Affike: countries[] field from API
 * - AdSwedMedia: countries[] field from API
 * - AdBlueMedia: NO country field in API - uses requested country as fallback assumption
 */
type PreviousCacheList = { firstSync: boolean; hash: string };

/**
 * The stored cached list of one (provider, country), reduced to its hash. `firstSync` = no row yet, or a
 * placeholder row created by claim_feed_refresh (last_synced_at at the epoch). The row is small (~3 KB avg).
 */
async function readPreviousCacheList(providerId: string, country: string): Promise<PreviousCacheList> {
  const { data, error } = await supabaseAdmin
    .from("offer_feed_cache")
    .select("offers, last_synced_at")
    .eq("provider_id", providerId)
    .eq("country", country)
    .maybeSingle();
  if (error || !data) return { firstSync: true, hash: "" };
  const syncedAt = data.last_synced_at ? new Date(data.last_synced_at).getTime() : 0;
  if (!(syncedAt > 86_400_000)) return { firstSync: true, hash: "" };
  return { firstSync: false, hash: stableHash(data.offers ?? []) };
}

/** (offer, country) pairs per availability RPC call; keeps each statement far below the 8 s timeout. */
const AVAILABILITY_CHUNK = 2000;

async function updateOfferCountryAvailability(
  providerId: string,
  providerSlug: string,
  requestedCountry: string,
  normalizedOffers: NormalizedOffer[],
  upsertedDbOffers: Array<{ id: string; external_offer_id: string | null }>,
  metrics?: RefreshMetrics,
): Promise<void> {
  const offerIds: string[] = [];
  const countries: string[] = [];

  // Build map of externalOfferId -> dbId for quick lookup
  const externalIdToDbId = new Map<string, string>();
  for (const dbOffer of upsertedDbOffers) {
    if (dbOffer.external_offer_id) {
      externalIdToDbId.set(dbOffer.external_offer_id, dbOffer.id);
    }
  }

  // Extract countries from normalized offers (which come from adapters)
  for (const normalizedOffer of normalizedOffers) {
    const dbId = externalIdToDbId.get(normalizedOffer.externalOfferId);
    if (!dbId) continue; // Shouldn't happen, but be defensive

    const offerCountries = normalizedOffer.countries ?? [];

    if (offerCountries.length > 0) {
      // Provider returned per-offer country data - use it
      for (const countryCode of offerCountries) {
        // Skip "all" marker - empty array means global, not literal "all" country
        if (countryCode.toLowerCase() === "all") continue;
        offerIds.push(dbId);
        countries.push(countryCode.toUpperCase());
      }
    } else if (providerSlug === "adbluemedia") {
      // Empty countries array means offer is globally available (no geo-restriction).
      // AdBlueMedia's API has no country field, so the requested country is assumed
      // (fallback assumption, may not be accurate).
      offerIds.push(dbId);
      countries.push(requestedCountry.toUpperCase());
    }
    // For other providers: empty array means global offer, no row written
    // (absence in offer_country_availability = available everywhere)
  }

  // ONE round trip: upsert every (offer, country) pair and delete the (provider, requestedCountry)
  // rows whose offer is not in this refresh, in one transaction (upsert_offer_country_availability,
  // migration 20270921000000). An empty refresh (no offers) clears the provider+country rows,
  // like before. Retried with backoff; a failure is logged and never aborts the refresh
  // (availability is supplementary data), and nothing is half-written.
  // The pairs go in chunks (AVAILABILITY_CHUNK): one statement over every pair of a multi-country feed
  // ran into the 8 s statement_timeout. Every chunk passes the FULL keep list, so the cleanup inside
  // the RPC only ever removes rows of offers that are no longer in the feed, whichever chunk runs it.
  // That makes it safe with the old and the new SQL function (no dependency on deploy order) and a
  // failed chunk can never delete anything that is still listed. No pairs = one call that clears.
  const seenAt = new Date().toISOString();
  const keepIds = upsertedDbOffers.map((o) => o.id);
  let ok = true;
  const starts = offerIds.length === 0 ? [0] : Array.from({ length: Math.ceil(offerIds.length / AVAILABILITY_CHUNK) }, (_, k) => k * AVAILABILITY_CHUNK);
  for (const start of starts) {
    if (!ok) break;
    ok = await withDbRetry("availability upsert", () =>
      (supabaseAdmin as any).rpc("upsert_offer_country_availability", {
        p_provider_id: providerId,
        p_country: requestedCountry,
        p_offer_ids: offerIds.slice(start, start + AVAILABILITY_CHUNK),
        p_countries: countries.slice(start, start + AVAILABILITY_CHUNK),
        p_keep_offer_ids: keepIds,
        p_seen_at: seenAt,
      }),
    );
    if (metrics) metrics.dbRoundTrips++;
  }
  if (!ok) {
    console.warn(`[feed-cache] availability update failed for ${providerSlug} ${requestedCountry}; previous rows kept`);
  }
}

/**
 * Run a Supabase call up to 3 times with backoff (0.4 s, 1.2 s) on an error result or a thrown
 * network error (fetch failed / ECONNRESET / other side closed). Returns false after the last try;
 * never throws.
 */
async function withDbRetry(
  label: string,
  run: () => PromiseLike<{ error: { message: string } | null }>,
): Promise<boolean> {
  const delays = [400, 1200];
  for (let attempt = 0; ; attempt++) {
    let message: string;
    try {
      const { error } = await run();
      if (!error) return true;
      message = error.message;
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    const delay = delays[attempt];
    if (delay === undefined) {
      console.error(`[feed-cache] ${label} failed after ${attempt + 1} attempts:`, message);
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

/**
 * Fetch this provider's feed for `country`, upsert into `offers`, and write the country cache row.
 * Bounded by the network's configured max offers. Throws on adapter/config failure.
 */
async function refreshProviderCountry(
  provider: OfferProvider,
  country: string,
  settings: FeedSettings,
  ip?: string | null,
  fetchTimeoutMs?: number,
  metrics?: RefreshMetrics,
): Promise<CachedOffer[]> {
  // In-flight deduplication: only one refresh per provider+country at a time
  const dedupeKey = `${provider.id}:${country}`;
  const inFlight = _refreshInFlight.get(dedupeKey);
  if (inFlight) {
    await inFlight;
    // After waiting, fetch from DB cache
    const { data } = await supabaseAdmin
      .from("offer_feed_cache")
      .select("offers")
      .eq("provider_id", provider.id)
      .eq("country", country)
      .maybeSingle();
    return ((data?.offers as CachedOffer[]) ?? []);
  }

  // Start refresh and store promise
  const refreshPromise = (async () => {
    const refreshStartTime = Date.now();
    try {
  const adapter = getAdapter(provider.slug);
  if (!adapter) throw new Error(`No adapter registered for "${provider.slug}"`);

  const configError = adapter.validateConfig?.(
    (provider.sync_config ?? {}) as Record<string, unknown>,
  );
  if (configError) throw new Error(configError);

  const { maxOffers } = readNetworkFeedConfig(provider.slug, provider.sync_config);
  const seenAt = new Date().toISOString();

  // The detected country is passed through to the adapter (adapters that support a GEO param can
  // use it; AdBlueMedia's feed endpoint has no country param, so its request stays unchanged).
  // Adapters do not accept an AbortSignal, so the timeout is a Promise.race: on timeout we throw
  // before any DB write, and the late adapter result (if any) is discarded.
  // Providers with a published request limit: reserve a call slot from the SHARED limiter first.
  // No slot -> nothing is sent; the caller defers this refresh and the cached feed stays in use.
  if (needsViewerIp(provider.slug) && !ip) {
    throw new Error(`${provider.name ?? provider.slug} picks offers by the viewer's IP: it is refreshed when a user opens the feed.`);
  }
  await reserveProviderCallOrThrow(provider.slug);

  const fetchCpu = cpuMark();
  const fetchPromise = adapter.fetchOffers(provider, {
    country,
    ...(ip ? { ip } : {}),
    // Cron (metrics passed): adapters with their own timeout/retry use the cron cap, no retry.
    ...(metrics && fetchTimeoutMs ? { fetchTimeoutMs, noRetry: true } : {}),
  });
  const fetched = fetchTimeoutMs
    ? await withTimeout(fetchPromise, fetchTimeoutMs, `${provider.slug} fetch timed out after ${fetchTimeoutMs}ms`)
    : await fetchPromise;
  if (metrics) metrics.fetchCpuMs += cpuSince(fetchCpu);
  // Offers with an active offer task are kept even beyond the cap, so they are not mistaken for "gone".
  const limited = limitKeepingPinned(
    fetched,
    maxOffers,
    fetched.length > maxOffers ? await taskPinnedExternalIds(provider.id) : new Set<string>(),
  );
  const writeCpu = cpuMark();

  let cached: CachedOffer[] = [];
  let offersUpserted = 0;
  let fullTouch = false;
  let previousCache: PreviousCacheList = { firstSync: true, hash: "" };
  const newImageCandidates: ImageConversionCandidate[] = [];
  if (limited.length) {
    const hasImageUrl = await offersHasImageUrl();
    // ONE lookup of the existing rows for exactly these external ids (was: an image_url lookup
    // plus a scan of EVERY offer of the provider, 1000 rows per page, for the manual flags).
    // Error -> throw, like the old manual-flags scan: never risk overwriting admin category/tags.
    if (metrics) metrics.dbRoundTrips += Math.ceil(limited.length / EXISTING_LOOKUP_CHUNK);
    const hasSectionCols = await offersHasSectionColumns();
    const existing = await loadExistingOffers(
      provider.id,
      limited.map((o) => o.externalOfferId),
      hasImageUrl,
      hasSectionCols,
    );
    const storedImages = new Map<string, string>();
    const manualFlags = new Map<string, { categoryManual: boolean; tagsManual: boolean; casinoManual: boolean }>();
    for (const [externalId, row] of existing) {
      if (row.imageUrl) storedImages.set(externalId, row.imageUrl);
      manualFlags.set(externalId, {
        categoryManual: row.categoryManual,
        tagsManual: row.tagsManual,
        casinoManual: row.casinoManual,
      });
    }
    /**
     * Some providers send artwork inline as a base64 data URI. Those are uploaded
     * to Storage here and only the resulting URL is persisted, so the offers table
     * never holds an inline blob. Skips offers that already have an image_url, so
     * a re-sync does no upload work.
     */
    const uploadedImages = hasImageUrl
      ? await materializeInlineOfferImages(provider, limited, storedImages)
      : new Map<string, string>();

    const rows = limited.map((o) => {
      const row = offerRowFromNormalized(provider, o, seenAt) as Record<string, unknown>;
      if (hasImageUrl) {
        // Precedence: a URL from the feed, then one we just uploaded, then whatever
        // is already stored. That last fallback matters — this is a bulk upsert, so
        // image_url is written for every row, and without it a sync where the feed
        // has no image would null out a previously uploaded one.
        // Exception: a thumbnail we already converted onto our Storage is kept, otherwise every
        // refresh would put the full-size provider URL back.
        const stored = storedImages.get(o.externalOfferId);
        const imageUrl = isOwnStorageUrl(stored)
          ? stored!
          : (imageUrlFromIcon(o.icon) ??
            uploadedImages.get(o.externalOfferId) ??
            stored ??
            null);
        row["image_url"] = imageUrl;
      }
      // Strip category/tags if admin has manually set them
      const flags = manualFlags.get(o.externalOfferId);
      if (flags?.categoryManual) delete row["category"];
      if (flags?.tagsManual) delete row["tags"];
      if (flags?.casinoManual) delete row["is_casino"];
      return row;
    });
    // Only rows that changed (or all rows on the 6 h full touch) are written; unchanged rows reuse the
    // ids we already read. Same upsert as before (same columns, onConflict provider_id,external_offer_id),
    // in chunks of OFFERS_UPSERT_CHUNK.
    const plan = planOfferWrites(
      rows,
      new Map([...existing].map(([externalId, row]) => [externalId, row.stored])),
    );
    offersUpserted = plan.toUpsert.length;
    fullTouch = plan.fullTouch;
    type UpsertedRow = { id: string; external_offer_id: string | null; title: string; reward_amount: number | string; network_payout: number | string | null };
    const writtenByExternal = new Map<string, UpsertedRow>();
    for (const part of chunk(plan.toUpsert, OFFERS_UPSERT_CHUNK)) {
      if (metrics) metrics.dbRoundTrips++;
      const { data, error } = await supabaseAdmin
        .from("offers")
        .upsert(part as never, { onConflict: "provider_id,external_offer_id" })
        .select("id, external_offer_id, title, reward_amount, network_payout");
      if (error) throw error;
      for (const r of (data ?? []) as UpsertedRow[]) if (r.external_offer_id) writtenByExternal.set(r.external_offer_id, r);
    }
    const upserted: UpsertedRow[] = [];
    for (const row of rows) {
      const externalId = String(row["external_offer_id"] ?? "");
      const written = writtenByExternal.get(externalId);
      if (written) {
        upserted.push(written);
        continue;
      }
      const stored = existing.get(externalId)?.stored;
      if (stored && typeof stored["id"] === "string") {
        upserted.push({
          id: stored["id"],
          external_offer_id: externalId,
          title: String(stored["title"] ?? ""),
          reward_amount: stored["reward_amount"] as number | string,
          network_payout: (stored["network_payout"] ?? null) as number | string | null,
        });
      }
    }
    // New offers (not in the DB before this refresh) with a hot-linked image: converted at the end
    // of this refresh, cron only (metrics is only passed by the cron), bounded, never fatal.
    if (metrics) {
      const idByExternal = new Map(upserted.map((r) => [r.external_offer_id, r.id]));
      for (const row of rows) {
        if (newImageCandidates.length >= SYNC_IMAGE_LIMIT) break;
        const externalId = row["external_offer_id"] as string | undefined;
        const url = row["image_url"] as string | null | undefined;
        if (!externalId || existing.has(externalId) || !url || isOwnStorageUrl(url)) continue;
        if (!/^https:\/\//i.test(url)) continue;
        const id = idByExternal.get(externalId);
        if (id) newImageCandidates.push({ id, imageUrl: url, failCount: 0, providerSlug: provider.slug });
      }
    }
    cached = (upserted ?? []).map((r) => ({
      id: r.id,
      externalOfferId: r.external_offer_id,
      title: r.title,
      rewardAmount: Number(r.reward_amount),
      networkPayout: r.network_payout == null ? null : Number(r.network_payout),
      ...(needsViewerIp(provider.slug) && ip ? { geo: true } : {}),
    }));

    // Previous cache row (small JSON): decides whether the feed list changed.
    previousCache = await readPreviousCacheList(provider.id, country);
    const listChangedForAvailability = stableHash(cached) !== previousCache.hash;
    // Availability is rewritten only when something that feeds it may have changed (see
    // availabilityNeedsWrite); otherwise the RPC request is skipped completely.
    if (
      availabilityNeedsWrite({
        firstSync: previousCache.firstSync,
        fullTouch,
        upsertedCount: offersUpserted,
        listChanged: listChangedForAvailability,
      })
    ) {
      await updateOfferCountryAvailability(
        provider.id,
        provider.slug,
        country,
        limited, // Pass normalized offers with countries field populated by adapters
        upserted, // Pass DB offers for id mapping
        metrics,
      );
    }
  } else {
    // No offers in feed - clean up availability table for this provider+country
    previousCache = await readPreviousCacheList(provider.id, country);
    if (previousCache.firstSync || previousCache.hash !== stableHash([])) {
      await updateOfferCountryAvailability(provider.id, provider.slug, country, [], [], metrics);
    }
  }

  const expiresAt = new Date(
    Date.now() + Math.max(1, settings.refreshIntervalHours) * 60 * 60 * 1000,
  ).toISOString();

  // Same list as the stored one: only the timestamps/state change (small UPDATE); the JSON is not rewritten.
  const sameList = !previousCache.firstSync && stableHash(cached) === previousCache.hash;
  const cacheState = {
    last_synced_at: seenAt,
    expires_at: expiresAt,
    sync_error: null,
    consecutive_failures: 0,
    lock_until: null,
  };
  const { error: cacheError } = sameList
    ? await supabaseAdmin
        .from("offer_feed_cache")
        .update(cacheState as never)
        .eq("provider_id", provider.id)
        .eq("country", country)
    : await supabaseAdmin.from("offer_feed_cache").upsert(
        {
          provider_id: provider.id,
          country,
          offers: cached as never,
          offer_count: cached.length,
          ...cacheState,
        } as never,
        { onConflict: "provider_id,country" },
      );
  if (cacheError) throw cacheError;
  if (metrics) {
    metrics.dbRoundTrips++;
    metrics.dbWriteCpuMs += cpuSince(writeCpu);
  }

  // Image step LAST: the refresh is already saved, so this can never fail or undo it.
  if (metrics && newImageCandidates.length) {
    try {
      const stats = await withTimeout(
        convertImageBatch(newImageCandidates, {
          concurrency: IMAGE_CONCURRENCY,
          stopStartingAt: Date.now() + SYNC_IMAGE_BUDGET_MS - 8_000,
        }),
        SYNC_IMAGE_BUDGET_MS,
        "sync image step timed out",
      );
      metrics.imagesConverted += stats.converted;
      metrics.imagesFailed += stats.failed;
      metrics.imagesCpuMs += stats.cpuMs;
    } catch (err) {
      console.warn(`[feed-cache] image step skipped for ${provider.slug} ${country}:`, err instanceof Error ? err.message : err);
    }
  }

  const refreshDuration = Date.now() - refreshStartTime;
  console.log(`[refreshProviderCountry] ${provider.slug} ${country} completed in ${refreshDuration}ms - ${cached.length} offers`);

  return cached;
    } finally {
      _refreshInFlight.delete(dedupeKey);
    }
  })();

  _refreshInFlight.set(dedupeKey, refreshPromise);
  // The refresh already returns the list it wrote: no second SELECT of the cache row.
  return await refreshPromise;
}

// Refresh claim settings (see claim_feed_refresh in migration 20270915000000_feed_refresh_lock).
const REFRESH_LOCK_SECONDS = 120;
const REFRESH_COOLDOWN_SECONDS = 600;
const PROVIDER_FETCH_TIMEOUT_MS = 25_000;
/** Cron only: per-provider fetch cap (no retry inside adapters). User-triggered stays 25 s. */
const CRON_PROVIDER_FETCH_TIMEOUT_MS = 20_000;
/** Cron only: after this many timeout/network failures of one provider in a run, skip its rest. */
const CRON_PROVIDER_BREAKER_FAILURES = 2;

/** Timeout or network-level failure (not an auth/parse/business error). */
function isTimeoutOrNetworkFailure(message: string): boolean {
  return /timed out|timeout|network error|fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|other side closed/i.test(
    message,
  );
}

const OFFERS_UPSERT_CHUNK = 500;
/** External ids per existing-offers lookup query (kept well under URL limits). */
const EXISTING_LOOKUP_CHUNK = 250;

type ExistingOfferRow = {
  imageUrl: string | null;
  categoryManual: boolean;
  tagsManual: boolean;
  casinoManual: boolean;
  /** Stored columns used by planOfferWrites (id, last_seen_at, compared fields). */
  stored: Record<string, unknown>;
};

/**
 * Existing offers of this provider for exactly `externalIds` (image_url + manual flags), keyed by
 * external id. Replaces existingOfferImageUrls + the provider-wide manual-flags scan.
 * Throws on error (the old manual-flags scan threw, so admin overrides are never lost).
 */
async function loadExistingOffers(
  providerId: string,
  externalIds: string[],
  hasImageUrl: boolean,
  hasSectionCols = true,
): Promise<Map<string, ExistingOfferRow>> {
  const found = new Map<string, ExistingOfferRow>();
  const unique = [...new Set(externalIds.filter(Boolean))];
  for (const part of chunk(unique, EXISTING_LOOKUP_CHUNK)) {
    const { data, error } = await supabaseAdmin
      .from("offers")
      // One select gives both the admin-lock flags and the columns planOfferWrites compares (no extra request).
      .select(
        "external_offer_id, category_manual, tags_manual, casino_manual, " +
          OFFER_COMPARE_SELECT.split(", ")
            .filter((c) => (hasImageUrl || c !== "image_url") && (hasSectionCols || (c !== "is_multi_step" && c !== "is_casino")))
            .join(", "),
      )
      .eq("provider_id", providerId)
      .in("external_offer_id", part);
    if (error) throw error;
    for (const raw of (data ?? []) as unknown as Array<Record<string, unknown>>) {
      const id = raw["external_offer_id"];
      if (typeof id !== "string" || !id) continue;
      const url = raw["image_url"];
      found.set(id, {
        imageUrl: typeof url === "string" && url.trim().length > 0 ? url.trim() : null,
        categoryManual: Boolean(raw["category_manual"]),
        tagsManual: Boolean(raw["tags_manual"]),
        casinoManual: Boolean(raw["casino_manual"]),
        stored: raw,
      });
    }
  }
  return found;
}

/**
 * CPU metering for the cron (read-only diagnostics). process.cpuUsage() is per PROCESS: with the
 * cron running CRON_CONCURRENCY tasks at once, a phase's delta also includes CPU used by the
 * other tasks while it was awaiting, so the per-phase numbers overlap; `totalCpuMs` is exact.
 */
export type RefreshMetrics = {
  fetchCpuMs: number;
  dbWriteCpuMs: number;
  dbRoundTrips: number;
  imagesConverted: number;
  imagesFailed: number;
  imagesCpuMs: number;
};

/** Max new-offer images converted inside one provider-country refresh (cron only). */
const SYNC_IMAGE_LIMIT = 10;
/** Hard cap on the time a refresh spends on its image step. */
const SYNC_IMAGE_BUDGET_MS = 10_000;
const IMAGE_CONCURRENCY = 2;

type CpuMark = ReturnType<typeof process.cpuUsage> | null;
function cpuMark(): CpuMark {
  try {
    return typeof process !== "undefined" && process.cpuUsage ? process.cpuUsage() : null;
  } catch {
    return null;
  }
}
function cpuSince(mark: CpuMark): number {
  if (!mark) return 0;
  try {
    const d = process.cpuUsage(mark);
    return (d.user + d.system) / 1000;
  } catch {
    return 0;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderTimeoutError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Atomically claim the right to refresh one (provider, country) pair across ALL instances.
 * Returns false when another instance holds the lock, or the (backed-off) cooldown has not passed.
 */
async function claimFeedRefresh(providerId: string, country: string): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any).rpc("claim_feed_refresh", {
    p_provider_id: providerId,
    p_country: country,
    p_lock_seconds: REFRESH_LOCK_SECONDS,
    p_cooldown_seconds: REFRESH_COOLDOWN_SECONDS,
  });
  if (error) {
    console.error("[feed-cache] claim_feed_refresh failed:", error.message);
    return false;
  }
  return data === true;
}

const localProviderLimiter = createLocalLimiter();

/**
 * Reserve one request slot for a rate-limited provider (no-op for the others). Uses the shared
 * reserve_provider_api_call RPC; if that RPC is unavailable, falls back to a stricter per-instance
 * window instead of failing open.
 */
async function reserveProviderCallOrThrow(slug: string): Promise<void> {
  const limit = PROVIDER_API_LIMITS[slug];
  if (!limit) return;
  let wait: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any).rpc("reserve_provider_api_call", {
    p_slug: slug,
    p_max: limit.max,
    p_window_seconds: limit.windowSeconds,
  });
  if (error || typeof data !== "number") {
    console.warn(`[feed-cache] reserve_provider_api_call unavailable for ${slug}, using local limiter:`, error?.message);
    wait = localProviderLimiter(slug, limit);
  } else {
    wait = data;
  }
  if (wait > 0) throw new ProviderRateLimitedError(slug, wait);
}

/** Put a claimed refresh back in the queue: lock released, claimable again after `retryAfterSeconds`. No failure counted. */
async function deferFeedRefresh(providerId: string, country: string, retryAfterSeconds: number) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabaseAdmin as any).rpc("defer_feed_refresh", {
    p_provider_id: providerId,
    p_country: country,
    p_retry_after_seconds: Math.max(1, Math.ceil(retryAfterSeconds)),
    p_cooldown_seconds: REFRESH_COOLDOWN_SECONDS,
  });
  if (error) {
    console.error("[feed-cache] defer_feed_refresh failed:", error.message);
    // Fallback: at least release the lock.
    await supabaseAdmin
      .from("offer_feed_cache")
      .update({ lock_until: null } as never)
      .eq("provider_id", providerId)
      .eq("country", country);
  }
}

/** Record a failed refresh: bump consecutive_failures, store the error, release the lock. Offers are kept. */
async function recordRefreshFailure(providerId: string, country: string, message: string) {
  const { data } = await supabaseAdmin
    .from("offer_feed_cache")
    .select("consecutive_failures")
    .eq("provider_id", providerId)
    .eq("country", country)
    .maybeSingle();
  const failures = Number((data as { consecutive_failures?: number } | null)?.consecutive_failures ?? 0);
  const { error } = await supabaseAdmin
    .from("offer_feed_cache")
    .update({
      consecutive_failures: failures + 1,
      sync_error: message,
      lock_until: null,
    } as never)
    .eq("provider_id", providerId)
    .eq("country", country);
  if (error) console.error("[feed-cache] failed to record refresh failure:", error.message);
}

/**
 * Auth failure: back off EVERY country of this provider (not just the one that failed), across all
 * instances, via the same columns claim_feed_refresh checks. consecutive_failures >= 2 gives a
 * cooldown of 600 s * 4 = 40 min, so no country is retried for at least 30 min.
 */
async function backoffWholeProvider(providerId: string, message: string) {
  const nowIso = new Date().toISOString();
  const bump = await supabaseAdmin
    .from("offer_feed_cache")
    .update({ consecutive_failures: 2 } as never)
    .eq("provider_id", providerId)
    .lt("consecutive_failures" as never, 2);
  const mark = await supabaseAdmin
    .from("offer_feed_cache")
    .update({ last_attempt_at: nowIso, lock_until: null, sync_error: message } as never)
    .eq("provider_id", providerId);
  const err = bump.error ?? mark.error;
  if (err) console.error("[feed-cache] provider backoff update failed:", err.message);
}

/**
 * "expected" = auth failure / open circuit / timeout: logged at warn (auth failures log one clear
 * error inside the adapter instead of one per country).
 */
type ClaimedRefreshResult =
  | { ok: true; count: number }
  | { ok: false; message: string; expected: boolean; silent?: boolean; rateLimited?: boolean; retryAfterSeconds?: number };

/**
 * Run a refresh the caller has ALREADY claimed via claimFeedRefresh. Success resets the
 * failure counter and lock (inside refreshProviderCountry's cache upsert); failure is recorded
 * (per provider+country, or for the whole provider on an auth failure).
 * `taskTimeoutMs` caps the whole task (fetch + DB writes) for the time-budgeted cron.
 */
async function runClaimedRefresh(
  provider: OfferProvider,
  country: string,
  settings: FeedSettings,
  ip?: string | null,
  taskTimeoutMs?: number,
  metrics?: RefreshMetrics,
  fetchTimeoutMs: number = PROVIDER_FETCH_TIMEOUT_MS,
): Promise<ClaimedRefreshResult> {
  try {
    const run = refreshProviderCountry(provider, country, settings, ip, fetchTimeoutMs, metrics);
    const list = taskTimeoutMs
      ? await withTimeout(run, taskTimeoutMs, `${provider.slug} ${country} task exceeded ${taskTimeoutMs}ms`)
      : await run;
    return { ok: true, count: list.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : "feed refresh failed";
    if (err instanceof ProviderCircuitOpenError) {
      // This instance already logged the auth error and backed off the provider.
      return { ok: false, message, expected: true, silent: true };
    }
    // Request limit used up (our shared limiter, or the provider's own 429): defer, never a failure,
    // so no exponential backoff and no breaker. The cached feed keeps being served meanwhile.
    if (err instanceof ProviderRateLimitedError || isRateLimitMessage(message)) {
      const retryAfter =
        err instanceof ProviderRateLimitedError
          ? err.retryAfterSeconds
          : (PROVIDER_API_LIMITS[provider.slug]?.on429RetrySeconds ?? 300);
      await deferFeedRefresh(provider.id, country, retryAfter);
      return { ok: false, message, expected: true, rateLimited: true, retryAfterSeconds: retryAfter };
    }
    if (isProviderAuthFailure(err)) {
      await backoffWholeProvider(provider.id, message);
      return { ok: false, message, expected: true };
    }
    await recordRefreshFailure(provider.id, country, message);
    return { ok: false, message, expected: err instanceof ProviderTimeoutError };
  }
}

function logRefreshFailure(
  provider: OfferProvider,
  country: string,
  result: { message: string; expected: boolean; silent?: boolean },
) {
  if (result.silent) return;
  if (result.expected) {
    console.warn(`[feed-cache] refresh skipped/failed for ${provider.slug} ${country}:`, result.message);
  } else {
    console.error(`[feed-cache] Background refresh failed for ${provider.slug} ${country}:`, result.message);
  }
}

/** Claim + refresh in the background, after the response is sent. Never blocks the user request. */
function scheduleBackgroundRefresh(
  provider: OfferProvider,
  country: string,
  settings: FeedSettings,
  ip?: string | null,
) {
  waitUntil(
    (async () => {
      if (provider.enabled === false) return; // never claim/refresh a disabled provider
      if (!(await claimFeedRefresh(provider.id, country))) return;
      const result = await runClaimedRefresh(provider, country, settings, ip);
      if (!result.ok) logRefreshFailure(provider, country, result);
    })().catch((err) => {
      const message = err instanceof Error ? err.message : "background refresh failed";
      console.error(`[feed-cache] Background refresh error for ${provider.slug} ${country}:`, message);
    }),
  );
}

/**
 * Serve the cached offers for (provider, country). User requests never call the provider:
 *  - fresh row  -> return it
 *  - stale row  -> return the stale offers, refresh in the background if the claim succeeds
 *  - no row     -> return [], refresh in the background if the claim succeeds
 */
async function getOrRefreshProviderCountry(
  provider: OfferProvider,
  country: string,
  settings: FeedSettings,
  ip?: string | null,
  backgroundRefresh = true,
): Promise<CachedOffer[]> {
  const existing = await readCacheRow(provider.id, country);
  const fresh = existing && new Date(existing.expires_at).getTime() > Date.now();
  const stored = usableCachedOffers(provider.slug, (existing?.offers as unknown as CachedOffer[] | undefined) ?? []);
  // A viewer-geo row without any geo entry is old US-server data: refresh it even if not expired.
  if (fresh && (stored.length > 0 || !needsViewerIp(provider.slug))) return stored;

  // Skip the claim RPC when the row already shows it would fail (locked or in cooldown).
  if (backgroundRefresh && (ip || !needsViewerIp(provider.slug)) && !claimWouldFail(existing)) {
    scheduleBackgroundRefresh(provider, country, settings, ip);
  }
  return stored;
}

/** Mirror of claim_feed_refresh's lock + cooldown check, on a row we already read. */
function claimWouldFail(row: Awaited<ReturnType<typeof readCacheRow>>): boolean {
  if (!row) return false;
  const now = Date.now();
  if (row.lock_until && new Date(row.lock_until).getTime() >= now) return true;
  if (row.last_attempt_at) {
    const failures = Math.min(Number(row.consecutive_failures ?? 0), 6);
    const cooldownMs = REFRESH_COOLDOWN_SECONDS * 1000 * Math.min(2 ** failures, 36);
    if (new Date(row.last_attempt_at).getTime() >= now - cooldownMs) return true;
  }
  return false;
}

async function enabledProviders(): Promise<OfferProvider[]> {
  // Check in-memory cache
  if (_enabledProvidersCache && _enabledProvidersCache.expires > Date.now()) {
    return _enabledProvidersCache.data;
  }

  const { data, error } = await supabaseAdmin
    .from("offer_providers")
    .select("*")
    .eq("enabled", true);
  if (error) throw error;

  const providers = (data ?? []) as unknown as OfferProvider[];

  // Cache for 60s
  _enabledProvidersCache = {
    data: providers,
    expires: Date.now() + PROVIDERS_CACHE_TTL_MS,
  };

  return providers;
}

const COLD_COUNTRY_FALLBACK_LIMIT = 300;

/**
 * Network offers from enabled providers that have an offer_country_availability row for
 * exactly `country`: active, not expired, reward > 0, newest last_seen_at first, max 300.
 */
async function coldCountryOffers(
  country: string,
  providers: OfferProvider[],
): Promise<{ id: string; providerId: string }[]> {
  const { data, error } = await supabaseAdmin
    .from("offer_country_availability")
    .select("offer_id, provider_id, offers!inner(is_active, expires_at, reward_amount)")
    .eq("country", country)
    .in("provider_id", providers.map((p) => p.id))
    .eq("offers.is_active", true)
    .gt("offers.reward_amount", 0)
    .order("last_seen_at", { ascending: false })
    // Over-fetch so expired rows filtered below don't shrink the list under the limit.
    .limit(COLD_COUNTRY_FALLBACK_LIMIT * 2);
  if (error) {
    console.error("[feed-cache] cold-country fallback query failed:", error.message);
    return [];
  }
  const now = Date.now();
  type Row = {
    offer_id: string;
    provider_id: string;
    offers: { is_active: boolean; expires_at: string | null; reward_amount: number | string } | null;
  };
  return ((data ?? []) as unknown as Row[])
    .filter((r) => {
      const o = r.offers;
      if (!o || !o.is_active) return false;
      if (o.expires_at && new Date(o.expires_at).getTime() <= now) return false;
      return hasValidReward(Number(o.reward_amount));
    })
    .slice(0, COLD_COUNTRY_FALLBACK_LIMIT)
    .map((r) => ({ id: r.offer_id, providerId: r.provider_id }));
}

/**
 * Fallback path: assemble the snapshot list inline (used only when no snapshot row exists yet).
 * In-memory 60 s cache + in-flight dedupe per country. Returns the shared list; never mutate it.
 */
export async function assembleFeaturedImpl(
  country: string,
  settings: FeedSettings,
  ip?: string | null,
): Promise<SnapshotOffer[]> {
  const cached = _assembledCache.get(country);
  if (cached && cached.expires > Date.now()) return cached.offers;

  const inFlight = _assembleInFlight.get(country);
  if (inFlight) return inFlight;

  const buildPromise = buildFeaturedSnapshotOffers(country, settings, ip, true).then((offers) => {
    _assembledCache.set(country, { offers, expires: Date.now() + ASSEMBLED_CACHE_TTL_MS });
    return offers;
  });
  _assembleInFlight.set(country, buildPromise);
  try {
    return await buildPromise;
  } finally {
    _assembleInFlight.delete(country);
  }
}

/** Network offers below this count trigger the same-country availability fallback. */
const COLD_COUNTRY_MIN_NETWORK_OFFERS = 30;
const ID_CHUNK = 200;

function chunk<T>(items: T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Build the non-user-specific Featured list for one country, in PRE-SHUFFLE order with a `_k`
 * bucket per item (see feed-personalize.server.ts). This is what offer_feed_snapshots stores.
 * `backgroundRefresh` = false skips scheduling provider refreshes (the cron just ran them).
 */
export async function buildFeaturedSnapshotOffers(
  country: string,
  settings: FeedSettings,
  ip?: string | null,
  backgroundRefresh = true,
): Promise<SnapshotOffer[]> {
  const [providers, hasImageUrl, hasSectionCols] = await Promise.all([
    enabledProviders(),
    offersHasImageUrl(),
    offersHasSectionColumns(),
  ]);

  const weightByProviderId = new Map(
    providers.map((p) => [p.id, readNetworkFeedConfig(p.slug, p.sync_config).weight]),
  );
  const slugByProviderId = new Map(providers.map((p) => [p.id, p.slug]));

  // Gather network offer ids per provider for this country (refresh on miss/expiry) - IN PARALLEL
  const collected = new Map<string, number>(); // offerId -> highest provider weight

  const providerResults = await Promise.all(
    providers.map(async (provider) => {
      const list = await getOrRefreshProviderCountry(provider, country, settings, ip, backgroundRefresh);
      return { provider, list };
    }),
  );

  // Collect results
  for (const { provider, list } of providerResults) {
    const weight = weightByProviderId.get(provider.id) ?? 1;
    for (const item of list) {
      collected.set(item.id, Math.max(collected.get(item.id) ?? 0, weight));
    }
  }

  // Cold / thin country: fewer than 30 network offers cached for THIS country (e.g. only one
  // network has data). Add network offers already recorded as available in this exact country.
  // Never borrow another country's offers; if nothing matches, only manual offers show.
  if (collected.size < COLD_COUNTRY_MIN_NETWORK_OFFERS && providers.length > 0) {
    for (const { id, providerId } of await coldCountryOffers(country, providers.filter((p) => !needsViewerIp(p.slug)))) {
      collected.set(id, Math.max(collected.get(id) ?? 0, weightByProviderId.get(providerId) ?? 1));
    }
  }

  // Load network offers and manual offers IN PARALLEL
  // For network offers, we need to filter by country availability
  const collectedIds = [...collected.keys()];
  const [networkOffersData, manualRowsData, visibleIds] = await Promise.all([
    // Network offers query - JOIN offer_providers for provider name, chunked to 200 ids per query.
    // Exclude offers that have active offer_tasks (network offer tasks)
    Promise.all(
      chunk(collectedIds).map((ids) =>
        supabaseAdmin
          .from("offers")
          .select(
            "id, title, description, requirements, not_allowed, icon, reward_amount, click_url, source, provider_id, external_offer_id, is_active, expires_at, is_limited_deal, deal_group_id, actual_cost, payout_percentage, max_payout_cap, display_price, display_percent, payout_mode, category, category_manual, tags, tags_manual, push_to_bottom, devices, revenue_share, raw_payload, last_seen_at, offer_providers!inner(name, default_revenue_share), offer_tasks!left(is_active)" +
              imageCol(hasImageUrl) +
              sectionCols(hasSectionCols, true),
          )
          .in("id", ids)
          .eq("is_active", true),
      ),
    ).then((results) => {
      const failed = results.find((r) => r.error);
      if (failed?.error) throw failed.error;
      return { data: results.flatMap((r) => (r.data ?? []) as unknown[]) };
    }),
    // Manual featured offers query - JOIN offer_providers for provider name
    // Exclude offers that have active offer_tasks (network offer tasks)
    supabaseAdmin
      .from("offers")
      .select(
        "id, title, description, requirements, not_allowed, icon, reward_amount, click_url, source, provider_id, external_offer_id, countries, admin_priority, sort_order, is_active, is_featured, expires_at, is_limited_deal, deal_group_id, actual_cost, payout_percentage, max_payout_cap, display_price, display_percent, payout_mode, category, category_manual, tags, tags_manual, devices, revenue_share, raw_payload, offer_providers(name, slug, default_revenue_share), offer_tasks!left(is_active)" +
          imageCol(hasImageUrl) +
          sectionCols(hasSectionCols, false),
      )
      .eq("source", "manual")
      .eq("is_featured", true)
      .eq("is_active", true)
      .order("admin_priority", { ascending: false })
      .order("sort_order", { ascending: true }),
    // Offers visible in this country: availability row for this country, or no availability rows
    // at all (global). One RPC with a uuid[] body instead of 1000-id query strings.
    visibleOfferIdsForCountry(collectedIds, country),
  ]);

  // Offers the network stopped sending (stale cached lists of rarely refreshed countries) are hidden.
  const latestSeenByProvider = await providerLatestSeen(providers.map((p) => p.id));
  // Process network offers - filter by country availability
  const now = Date.now();
  const networkOffers: FeaturedOffer[] = ((networkOffersData.data ?? []) as any[])
    .filter((o) => !o.expires_at || new Date(o.expires_at).getTime() > now)
    .filter((o) => !isOfferGone(o, latestSeenByProvider))
    .filter((o) => hasValidReward(Number(o.reward_amount))) // Filter zero-reward offers
    .filter((o) => {
      // Filter out offers with active offer_tasks (network offer tasks)
      if (o.offer_tasks && o.offer_tasks.length > 0) {
        const hasActiveTask = o.offer_tasks.some((task: any) => task.is_active === true);
        if (hasActiveTask) return false;
      }
      // Include offers available in this country OR offers with no availability data (global)
      return visibleIds.has(o.id);
    })
    .map((o) => ({
      id: o.id,
      external_offer_id: o.external_offer_id ?? null,
      title: o.title,
      description: o.description,
      requirements: o.requirements,
      not_allowed: (o as { not_allowed?: string }).not_allowed ?? "",
      icon: o.icon,
      image_url: pickImageUrl(o as { image_url?: string | null; icon?: string | null }),
      reward_amount: Number(o.reward_amount),
      display_price: (o as { display_price?: string | null }).display_price ?? null,
      display_percent:
        (o as { display_percent?: number | null }).display_percent != null
          ? Number((o as { display_percent?: number }).display_percent)
          : null,
      click_url: o.click_url,
      source: o.source,
      provider_id: o.provider_id,
      provider_slug: o.provider_id ? (slugByProviderId.get(o.provider_id) ?? null) : null,
      provider_name: o.offer_providers?.name ?? null,
      devices: Array.isArray(o.devices) ? o.devices : [],
      is_limited_deal: Boolean((o as { is_limited_deal?: boolean }).is_limited_deal),
      deal_group_id: (o as { deal_group_id?: string | null }).deal_group_id ?? null,
      actual_cost: (o as { actual_cost?: number | null }).actual_cost ?? null,
      payout_percentage: Number((o as { payout_percentage?: number }).payout_percentage ?? 110),
      max_payout_cap: (o as { max_payout_cap?: number | null }).max_payout_cap ?? null,
      payout_mode: ((o as { payout_mode?: string }).payout_mode ??
        "manual") as FeaturedOffer["payout_mode"],
      category: (o as { category?: string | null }).category ?? null,
      tags: normalizeStoredTags((o as { tags?: string[] }).tags),
      _tagsManual: Boolean((o as { tags_manual?: boolean }).tags_manual),
      _pushToBottom: (o as { push_to_bottom?: boolean | null }).push_to_bottom ?? null,
    }));

  // Tag each network offer with the bucket it lands in after the per-user shuffle
  // (r = with image, b = casino/push-to-bottom with image, n = no image). The shuffle itself
  // runs per request in personalizeFeed, so the snapshot keeps the pre-shuffle order.
  const taggedNetworkOffers: SnapshotOffer[] = networkOffers.map((offer) =>
    Object.assign(offer, {
      _k: networkBucket(
        hasValidImage(offer.image_url),
        (offer as { _pushToBottom?: boolean | null })._pushToBottom,
        () => isCasinoOffer(offer.title, offer.description),
      ),
    }),
  );

  // Process manual featured offers
  const manualOffers: FeaturedOffer[] = ((manualRowsData.data ?? []) as any[])
    .filter((o) => !o.expires_at || new Date(o.expires_at).getTime() > now)
    .filter((o) => {
      const countries = (o.countries ?? []) as string[];
      return countries.length === 0 || countries.includes(country);
    })
    .filter((o) => hasValidReward(Number(o.reward_amount))) // Filter zero-reward offers
    .filter((o) => {
      // Filter out offers with active offer_tasks (network offer tasks)
      if (o.offer_tasks && o.offer_tasks.length > 0) {
        const hasActiveTask = o.offer_tasks.some((task: any) => task.is_active === true);
        if (hasActiveTask) return false;
      }
      return true;
    })
    .map((o) => ({
      id: o.id,
      external_offer_id: o.external_offer_id ?? null,
      title: o.title,
      description: o.description,
      requirements: o.requirements,
      not_allowed: (o as { not_allowed?: string }).not_allowed ?? "",
      icon: o.icon,
      image_url: pickImageUrl(o as { image_url?: string | null; icon?: string | null }),
      reward_amount: Number(o.reward_amount),
      display_price: (o as { display_price?: string | null }).display_price ?? null,
      display_percent:
        (o as { display_percent?: number | null }).display_percent != null
          ? Number((o as { display_percent?: number }).display_percent)
          : null,
      click_url: o.click_url,
      source: o.source,
      provider_id: o.provider_id,
      provider_slug: null,
      provider_name: o.offer_providers?.name ?? null,
      devices: Array.isArray(o.devices) ? o.devices : [],
      is_limited_deal: Boolean((o as { is_limited_deal?: boolean }).is_limited_deal),
      deal_group_id: (o as { deal_group_id?: string | null }).deal_group_id ?? null,
      actual_cost: (o as { actual_cost?: number | null }).actual_cost ?? null,
      payout_percentage: Number((o as { payout_percentage?: number }).payout_percentage ?? 110),
      max_payout_cap: (o as { max_payout_cap?: number | null }).max_payout_cap ?? null,
      payout_mode: ((o as { payout_mode?: string }).payout_mode ??
        "manual") as FeaturedOffer["payout_mode"],
      category: (o as { category?: string | null }).category ?? null,
      tags: normalizeStoredTags((o as { tags?: string[] }).tags),
      _tagsManual: Boolean((o as { tags_manual?: boolean }).tags_manual),
    }));

  const manualTagged: SnapshotOffer[] = manualOffers.map((o) => Object.assign(o, { _k: "m" as const }));
  const combined: SnapshotOffer[] = [...manualTagged, ...taggedNetworkOffers];
  // Overlay auto-tags for offers that don't have admin-locked tags (also removes _tagsManual /
  // _pushToBottom). Tags are order-independent, so running this pre-shuffle is equivalent.
  // Auto-tags ("Easy" reads requirements length) and the casino bucket above both run on the
  // ORIGINAL text, so they are unchanged by the detail fields applied below.
  await applyAutoTags(combined);

  // Detail fields for the instant detail screen, computed once per country build. raw_payload is
  // read from the build rows only; it never goes into the snapshot.
  const detailInputs = new Map<string, SnapshotDetailRow>();
  for (const row of (networkOffersData.data ?? []) as SnapshotDetailRow[]) detailInputs.set(row.id, row);
  for (const row of (manualRowsData.data ?? []) as SnapshotDetailRow[]) detailInputs.set(row.id, row);
  for (const item of combined) {
    const row = detailInputs.get(item.id);
    if (!row) continue;
    const providerSlug =
      (item.provider_id ? slugByProviderId.get(item.provider_id) : null) ??
      row.offer_providers?.slug ??
      null;
    const detail = buildSnapshotDetailFields({
      providerSlug,
      rawPayload: row.raw_payload,
      rewardAmount: Number(row.reward_amount),
      // Same truthy check as getOfferByIdImpl (0 / null -> provider default share).
      revenueShare: row.revenue_share ? Number(row.revenue_share) : null,
      defaultRevenueShare: Number(row.offer_providers?.default_revenue_share ?? 0.6),
      description: row.description,
      requirements: row.requirements,
      notAllowed: row.not_allowed,
    });
    Object.assign(item, detail);
  }

  // Games / Apps sections: scores for this country, computed ONCE per rebuild from offer_rank_stats
  // (one rpc call) and stored as `_r` on each eligible offer. Ordering, hidden/platform filtering and
  // the casino / exploration / provider-run rules run per request in personalizeSections().
  if (hasSectionCols) {
    const [statsPayload, blockedCountries] = await Promise.all([loadRankStats(country), loadCasinoBlockedCountries()]);
    const casinoBlocked = blockedCountries.includes(country.toUpperCase());
    const scoreInputs: ScoreInput[] = combined.map((item) => {
      const row = detailInputs.get(item.id);
      return {
        id: item.id,
        provider_slug: item.provider_slug,
        provider_id: item.provider_id,
        source: item.source,
        category: item.category,
        is_multi_step: row?.is_multi_step === true,
        is_casino: row?.is_casino === true,
        admin_priority: Number(row?.admin_priority ?? 0),
        reward_amount: item.reward_amount,
      };
    });
    const ranks = computeSectionScores(scoreInputs, parseRankStatsPayload(statsPayload), country.toUpperCase(), casinoBlocked);
    for (const item of combined) {
      if (detailInputs.get(item.id)?.is_casino === true) item.is_casino = true;
      const rank = ranks.get(item.id);
      // Offers that belong to no section (and casino offers in a blocked country) carry no `_r`.
      if (rank && (rank.g !== undefined || rank.a !== undefined)) item._r = rank;
    }
  }
  return combined;
}

type SnapshotDetailRow = {
  id: string;
  reward_amount: number | string;
  revenue_share?: number | string | null;
  raw_payload?: unknown;
  description?: string | null;
  requirements?: string | null;
  not_allowed?: string | null;
  offer_providers?: { slug?: string | null; default_revenue_share?: number | string | null } | null;
  is_multi_step?: boolean | null;
  is_casino?: boolean | null;
  admin_priority?: number | null;
};

/** Offer ids (subset of `ids`) visible in `country`, via visible_offer_ids_for_country (chunked). */
async function visibleOfferIdsForCountry(ids: string[], country: string): Promise<Set<string>> {
  const visible = new Set<string>();
  if (!ids.length) return visible;
  const results = await Promise.all(
    chunk(ids, 1000).map((part) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabaseAdmin as any).rpc("visible_offer_ids_for_country", { p_ids: part, p_country: country }),
    ),
  );
  for (const r of results as { data: unknown; error: { message: string } | null }[]) {
    if (r.error) throw new Error(`visible_offer_ids_for_country failed: ${r.error.message}`);
    for (const row of (r.data ?? []) as unknown[]) {
      // setof uuid comes back as bare strings; tolerate { visible_offer_ids_for_country: id } too.
      const id =
        typeof row === "string"
          ? row
          : (row as Record<string, string> | null)?.["visible_offer_ids_for_country"];
      if (id) visible.add(id);
    }
  }
  return visible;
}

// ---------------------------------------------------------------------------------------------
// Snapshot storage (offer_feed_snapshots; service role only)
// ---------------------------------------------------------------------------------------------

const SNAPSHOT_TTL_MS = 10 * 60_000;
const PARSED_SNAPSHOT_TTL_MS = 30_000;
const SNAPSHOT_LOCK_SECONDS = 120;
const SNAPSHOT_COOLDOWN_SECONDS = 120;

type StoredSnapshot = { offers: SnapshotOffer[]; expiresAt: number };
/** Parsed snapshot per country, kept 30 s so a request does not re-download/parse the list. */
const _parsedSnapshots = new Map<string, { snapshot: StoredSnapshot | null; cachedUntil: number }>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snapshotsTable = () => (supabaseAdmin as any).from("offer_feed_snapshots");

/** Read one country's snapshot. Placeholder rows (built_at = epoch) count as missing. */
async function readSnapshot(country: string): Promise<StoredSnapshot | null> {
  const mem = _parsedSnapshots.get(country);
  if (mem && mem.cachedUntil > Date.now()) return mem.snapshot;

  const { data, error } = await snapshotsTable()
    .select("offers, expires_at, built_at")
    .eq("country", country)
    .maybeSingle();
  if (error) {
    console.error("[feed-cache] snapshot read failed:", error.message);
    return null;
  }
  const row = data as { offers: unknown; expires_at: string; built_at: string } | null;
  const built = row ? new Date(row.built_at).getTime() : 0;
  const snapshot: StoredSnapshot | null =
    row && built > 0 && Array.isArray(row.offers)
      ? { offers: row.offers as SnapshotOffer[], expiresAt: new Date(row.expires_at).getTime() }
      : null;
  _parsedSnapshots.set(country, { snapshot, cachedUntil: Date.now() + PARSED_SNAPSHOT_TTL_MS });
  return snapshot;
}

async function claimSnapshotBuild(country: string): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any).rpc("claim_snapshot_build", {
    p_country: country,
    p_lock_seconds: SNAPSHOT_LOCK_SECONDS,
    p_cooldown_seconds: SNAPSHOT_COOLDOWN_SECONDS,
  });
  if (error) {
    console.error("[feed-cache] claim_snapshot_build failed:", error.message);
    return false;
  }
  return data === true;
}

async function storeSnapshot(country: string, offers: SnapshotOffer[]) {
  const now = Date.now();
  const { error } = await snapshotsTable().upsert(
    {
      country,
      offers,
      offer_count: offers.length,
      built_at: new Date(now).toISOString(),
      expires_at: new Date(now + SNAPSHOT_TTL_MS).toISOString(),
      build_lock_until: null,
    },
    { onConflict: "country" },
  );
  if (error) throw new Error(`snapshot store failed: ${error.message}`);
  _parsedSnapshots.set(country, {
    snapshot: { offers, expiresAt: now + SNAPSHOT_TTL_MS },
    cachedUntil: now + PARSED_SNAPSHOT_TTL_MS,
  });
}

/** Build + store one country's snapshot. Caller must have claimed it via claimSnapshotBuild. */
export async function buildFeaturedSnapshot(
  country: string,
  settings: FeedSettings,
  backgroundRefresh = true,
): Promise<number> {
  const offers = await buildFeaturedSnapshotOffers(country, settings, null, backgroundRefresh);
  await storeSnapshot(country, offers);
  return offers.length;
}

/** Claim + rebuild in the background (after the response). `prebuilt` skips the rebuild work. */
function scheduleSnapshotRebuild(country: string, settings: FeedSettings, prebuilt?: SnapshotOffer[]) {
  waitUntil(
    (async () => {
      if (!(await claimSnapshotBuild(country))) return;
      if (prebuilt) await storeSnapshot(country, prebuilt);
      else await buildFeaturedSnapshot(country, settings);
    })().catch((err) => {
      const message = err instanceof Error ? err.message : "snapshot rebuild failed";
      console.error(`[feed-cache] snapshot rebuild failed for ${country}:`, message);
    }),
  );
}

/**
 * Mark every snapshot as expired (served stale until the background rebuild) and clear the
 * in-memory caches. Called after admin writes that change the feed.
 */
export async function invalidateFeedSnapshots(): Promise<void> {
  _assembledCache.clear();
  _parsedSnapshots.clear();
  const nowIso = new Date().toISOString();
  const { error } = await snapshotsTable().update({ expires_at: nowIso }).gt("expires_at", nowIso);
  if (error) console.error("[feed-cache] snapshot invalidation failed:", error.message);
}

const KNOWN_TAGS: FeaturedOffer["tags"][number][] = ["Hot", "Trending", "Easy", "Popular"];
function normalizeStoredTags(raw: string[] | undefined | null): FeaturedOffer["tags"] {
  if (!Array.isArray(raw)) return [];
  const out: FeaturedOffer["tags"] = [];
  for (const t of raw) {
    const s = String(t);
    if ((KNOWN_TAGS as readonly string[]).includes(s)) out.push(s as FeaturedOffer["tags"][number]);
  }
  return out;
}

async function applyAutoTags(offers: (FeaturedOffer & { _tagsManual?: boolean; _pushToBottom?: boolean | null })[]) {
  const eligible = offers.filter((o) => !o._tagsManual);
  if (!eligible.length) {
    for (const o of offers) {
      delete o._tagsManual;
      delete (o as any)._pushToBottom;
    }
    return;
  }
  const { computeAutoTags, isCasinoOffer: isCasino } = await import("./tags.server");
  const map = await computeAutoTags(
    eligible.map((o) => ({
      id: o.id,
      reward_amount: Number(o.reward_amount),
      requirements: o.requirements ?? null,
      category: o.category ?? null,
      title: o.title,
      description: o.description,
      push_to_bottom: (o as any)._pushToBottom ?? null,
    })),
  );
  for (const o of offers) {
    if (!o._tagsManual) {
      const auto = map[o.id];
      if (auto?.length) o.tags = auto;
    }
    delete o._tagsManual;
    delete (o as any)._pushToBottom;
  }
}

export type FeaturedFeedResult = {
  country: string;
  offers: FeaturedOffer[];
  /** scope "home" only: the Games / Apps carousels, built from the same snapshot and claims query. */
  sections?: { games: FeaturedOffer[]; apps: FeaturedOffer[] };
};

/**
 * Enrich offers with user's claim status (if userId provided).
 * Adds claim_status and claim_reject_reason to each offer.
 * 
 * When multiple claims exist for one offer, picks by priority:
 * 1. approved > pending > started > rejected
 * 2. Within same status, picks newest (MAX created_at)
 */
async function enrichOffersWithClaimStatus(
  offers: FeaturedOffer[],
  userId: string | null,
): Promise<FeaturedOffer[]> {
  if (!userId || offers.length === 0) return offers;

  const offerIds = offers.map((o) => o.id);
  const { data: claims } = await supabaseAdmin
    .from("offer_claims")
    .select("offer_id, status, reject_reason, created_at")
    .eq("user_id", userId)
    .in("offer_id", offerIds)
    .order("created_at", { ascending: false });

  // Priority order: approved > pending > started > rejected
  const statusPriority: Record<string, number> = {
    approved: 4,
    pending: 3,
    started: 2,
    rejected: 1,
  };

  // Build map with best claim per offer
  const claimsByOfferId = new Map<string, { status: string; reject_reason: string | null }>();
  
  for (const claim of claims ?? []) {
    const existing = claimsByOfferId.get(claim.offer_id);
    const currentPriority = statusPriority[claim.status] ?? 0;
    const existingPriority = existing ? statusPriority[existing.status] ?? 0 : -1;
    
    // Replace if higher priority, or same priority (newest already first due to order)
    if (currentPriority > existingPriority) {
      claimsByOfferId.set(claim.offer_id, { 
        status: claim.status, 
        reject_reason: claim.reject_reason 
      });
    }
  }

  return offers.map((offer) => {
    const claim = claimsByOfferId.get(offer.id);
    return {
      ...offer,
      claim_status: claim?.status ?? null,
      claim_reject_reason: claim?.reject_reason ?? null,
    };
  });
}

/** (instance, country) -> last time a viewer-geo refresh was considered. */
const _viewerGeoCheckedAt = new Map<string, number>();

/**
 * Snapshot builds and the cron have no viewer IP, so viewer-geo feeds are refreshed from here, with the
 * requesting user's IP and country, in the background (at most every 10 min per country and instance).
 */
function refreshViewerGeoFeeds(country: string, settings: FeedSettings, ip?: string | null) {
  if (!ip || Date.now() - (_viewerGeoCheckedAt.get(country) ?? 0) < 10 * 60_000) return;
  _viewerGeoCheckedAt.set(country, Date.now());
  waitUntil(
    (async () => {
      for (const provider of await enabledProviders()) {
        if (needsViewerIp(provider.slug)) await getOrRefreshProviderCountry(provider, country, settings, ip, true);
      }
    })().catch((err) => console.warn("[feed-cache] viewer-geo refresh failed:", err instanceof Error ? err.message : err)),
  );
}

export async function getFeaturedFeedImpl(
  requestedCountry: string | null,
  scope: "home" | "all" | "games" | "apps",
  ip?: string | null,
  userId?: string | null,
  userPlatform?: "android" | "ios" | "web" | null,
): Promise<FeaturedFeedResult> {
  const settings = await getFeedSettingsImpl();
  const country = normalizeCountry(requestedCountry) ?? settings.defaultCountry;

  // 1) Non-user-specific list: stored snapshot (stale is fine; rebuild in background), else the
  //    inline assemble path (first request for a new country) whose result seeds the snapshot.
  const [snapshot, claims] = await Promise.all([
    readSnapshot(country),
    userId ? fetchUserClaims(userId) : Promise.resolve([] as UserClaimRow[]),
  ]);

  refreshViewerGeoFeeds(country, settings, ip);
  let base: readonly SnapshotOffer[];
  if (snapshot) {
    base = snapshot.offers;
    if (snapshot.expiresAt <= Date.now()) scheduleSnapshotRebuild(country, settings);
  } else {
    let assembled: SnapshotOffer[] = [];
    try {
      assembled = await assembleFeaturedImpl(country, settings, ip);
      scheduleSnapshotRebuild(country, settings, assembled);
    } catch (err) {
      console.error(
        `[feed-cache] inline assemble failed for ${country}:`,
        err instanceof Error ? err.message : err,
      );
    }
    base = assembled;
  }

  // 2) Per-user pass: shuffle, hidden offers, home slice, platform, claim status, Revtoo, tags.
  const { REVTOO_USER_ID_PLACEHOLDER } = await import("./constants");
  const personalizeOpts = {
    seed: feedShuffleSeed(userId, ip),
    scope: scope === "home" ? ("home" as const) : ("all" as const),
    featuredSlots: settings.featuredSlots,
    platform: userPlatform ?? null,
    userId: userId ?? null,
    claims,
    revtooPlaceholder: REVTOO_USER_ID_PLACEHOLDER,
    showNetworkOfferTags: process.env.SHOW_NETWORK_OFFER_TAGS === "true",
  };

  // View all (Games / Apps): the complete ranked list of one section, no de-duplication.
  if (scope === "games" || scope === "apps") {
    const sections = personalizeSections(base, { ...personalizeOpts, country }, scope);
    return { country, offers: scope === "games" ? sections.games : sections.apps };
  }

  const offers = personalizeFeed(base, personalizeOpts);
  if (scope === "home") {
    // Home carousels ride on the same response: no second request, no second claims query.
    return { country, offers, sections: personalizeSections(base, { ...personalizeOpts, country }, "home") };
  }
  return { country, offers };
}

/** All of the user's claims (newest first) with the claimed offer's deal_group_id. One query. */
async function fetchUserClaims(userId: string): Promise<UserClaimRow[]> {
  const { data, error } = await supabaseAdmin
    .from("offer_claims")
    .select("offer_id, status, reject_reason, created_at, offers:offer_id(deal_group_id)")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[feed-cache] claims query failed:", error.message);
    return [];
  }
  return (data ?? []) as unknown as UserClaimRow[];
}

/**
 * Get a single offer by ID with user's claim status.
 * Returns the same shape as a feed item.
 */
export async function getOfferByIdImpl(
  offerId: string,
  userId: string | null,
): Promise<FeaturedOffer | null> {
  const start = Date.now();
  
  const hasImageUrl = await offersHasImageUrl();

  const { data: offer, error } = await supabaseAdmin
    .from("offers")
    .select("*, offer_providers(slug, name, default_revenue_share), offer_tasks!left(is_active)")
    .eq("id", offerId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    console.error("[getOfferByIdImpl] error:", error.message);
    return null;
  }
  
  if (!offer) {
    return null;
  }

  // Filter out offers with active offer_tasks (should not appear in normal offers list)
  if ((offer as any).offer_tasks && (offer as any).offer_tasks.length > 0) {
    const hasActiveTask = (offer as any).offer_tasks.some((task: any) => task.is_active === true);
    if (hasActiveTask) {
      return null;
    }
  }

  // Extract provider info from join
  const providerData = (offer as any).offer_providers;
  const providerSlug: string | null = providerData?.slug ?? null;
  const providerName: string | null = providerData?.name ?? null;
  const defaultRevenueShare = Number(providerData?.default_revenue_share ?? 0.6);

  // Strip HTML first for all text fields
  const strippedDescription = stripHtml(offer.description ?? "");
  const strippedRequirements = stripHtml(offer.requirements ?? "");
  const strippedNotAllowed = stripHtml(offer.not_allowed ?? "");

  // Extract steps from raw_payload for all network offers (when requirements_manual is false/missing)
  // This works even before the requirements_manual migration runs
  const steps = extractStepsFromRawPayload(
    providerSlug,
    offer.raw_payload,
    Number(offer.reward_amount),
    offer.revenue_share ? Number(offer.revenue_share) : null,
    defaultRevenueShare,
  );
  
  if (steps && steps.length > 0) {
    // Steps extracted successfully
  }

  // Extract difficulty from raw_payload (adswedmedia only)
  const difficulty = extractDifficulty(providerSlug, offer.raw_payload);

  // Convert to FeaturedOffer shape
  const featuredOffer: FeaturedOffer = {
    id: offer.id,
    external_offer_id: offer.external_offer_id,
    title: offer.title,
    description: strippedDescription,
    requirements: strippedRequirements,
    not_allowed: strippedNotAllowed,
    icon: offer.icon ?? "",
    image_url: hasImageUrl ? imageUrlFromIcon(offer.image_url) : imageUrlFromIcon(offer.icon),
    reward_amount: Number(offer.reward_amount),
    display_price: offer.display_price,
    display_percent: offer.display_percent,
    click_url: offer.click_url,
    source: "manual",
    provider_id: offer.provider_id,
    provider_slug: providerSlug,
    provider_name: providerName,
    devices: Array.isArray(offer.devices) ? offer.devices : [],
    is_limited_deal: offer.is_limited_deal ?? false,
    deal_group_id: offer.deal_group_id,
    actual_cost: offer.actual_cost ? Number(offer.actual_cost) : null,
    payout_percentage: Number(offer.payout_percentage ?? 110),
    max_payout_cap: offer.max_payout_cap ? Number(offer.max_payout_cap) : null,
    payout_mode: (offer.payout_mode as "manual" | "manual_proof" | "auto_postback") ?? "manual",
    category: offer.category,
    tags: [],
    steps: steps ?? undefined,
    difficulty,
  } as FeaturedOffer;

  // Enrich with user's claim status
  const enriched = await enrichOffersWithClaimStatus([featuredOffer], userId);
  
  let result = enriched[0] ?? null;
  
  // Replace Revtoo user ID placeholder with real user ID (server-side)
  if (result && userId && result.click_url) {
    const { REVTOO_USER_ID_PLACEHOLDER } = await import("./constants");
    if (result.click_url.includes(REVTOO_USER_ID_PLACEHOLDER)) {
      result = {
        ...result,
        click_url: result.click_url.split(REVTOO_USER_ID_PLACEHOLDER).join(userId),
      };
    }
  }
  
  return result;
}

export type FeedRefreshSummary = {
  refreshed: { provider: string; country: string; count: number }[];
  errors: { provider: string; country: string; message: string }[];
  /** Tasks this run claimed and attempted (refreshed + errors). */
  processed: number;
  /** Tasks another instance holds, or still in failure/attempt cooldown (claim returned false). */
  skippedLocked: number;
  /** Tasks not started because the time budget ran out; picked up by the next run. */
  skippedBudget: number;
  /** Country snapshots rebuilt by this run. */
  snapshotsBuilt: number;
  /** Priority countries whose snapshot was not built (budget left, claimed elsewhere, or error). */
  snapshotsSkipped: number;
  durationMs: number;
  /**
   * process.cpuUsage() deltas (user + system, ms). totalCpuMs is exact for the run; the phase
   * numbers overlap because CRON_CONCURRENCY tasks run at once (see RefreshMetrics).
   */
  cpu: { fetchParseMs: number; dbWritesMs: number; snapshotsMs: number; totalMs: number };
  /** Supabase calls made inside provider refreshes (lookup, upserts, availability, cache row). */
  dbRoundTrips: number;
  imagesConverted: number;
  imagesFailed: number;
  /** process.cpuUsage() delta around the image work only (sync step + backfill), ms. */
  imagesCpuMs: number;
  /** Tasks skipped because their provider hit the per-run breaker (2 timeouts/network errors). */
  skippedBreaker: number;
  /** Providers whose breaker tripped in this run. */
  breakerTripped: string[];
  /** Tasks deferred because the provider's request limit was used up (re-queued, not errors). */
  skippedRateLimited: number;
};

/** Image backfill per cron run: max images, and the start-budget it needs to begin. */
const IMAGE_BACKFILL_LIMIT = 20;
const IMAGE_BACKFILL_MIN_REMAINING_MS = 20_000;

/**
 * Vercel kills the function at 300 s ("Task timed out after 300 seconds"). Before, only the
 * provider FETCH was capped (25 s); the DB work after it (up to 1000 offer upserts, image uploads,
 * availability writes) was not, so a task started near the budget could run for minutes.
 * Now: no new provider task starts after 240 s, every task is capped at 45 s in total, and a
 * snapshot build only starts before 250 s and is capped at 30 s, so the run ends by ~285 s.
 * Unstarted tasks stay expired and are picked up by the next run.
 */
const CRON_TIME_BUDGET_MS = 240_000;
const CRON_TASK_TIMEOUT_MS = 45_000;
const SNAPSHOT_PHASE_DEADLINE_MS = 250_000;
const SNAPSHOT_BUILD_TIMEOUT_MS = 30_000;
const CRON_CONCURRENCY = 3;
const PRIORITY_COUNTRY_DAYS = 14;
const PRIORITY_COUNTRY_LIMIT = 15;

async function topUserCountries(): Promise<string[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabaseAdmin as any).rpc("top_user_countries", {
    p_days: PRIORITY_COUNTRY_DAYS,
    p_limit: PRIORITY_COUNTRY_LIMIT,
  });
  if (error) {
    console.error("[refreshAllFeedsImpl] top_user_countries failed:", error.message);
    return [];
  }
  return ((data ?? []) as { country: string | null }[])
    .map((r) => normalizeCountry(r.country))
    .filter((c): c is string => Boolean(c));
}

/**
 * Background refresh entrypoint (called by the scheduled cron route).
 *
 * Order: every enabled provider for the default country and the top signup countries
 * (top_user_countries(14, 15)) first, then the remaining expired cache rows, most expired first.
 * Each task is claimed with claim_feed_refresh, so cron and user-triggered background refreshes
 * never run the same (provider, country) twice, and failing providers back off.
 * No new task starts once `CRON_TIME_BUDGET_MS` (240 s) has passed since `startedAt`; each
 * provider fetch is capped at 25 s and each whole task at 45 s; a timeout counts as a failure.
 *
 * `force` includes rows that are not expired yet (the claim cooldown still applies).
 */
export async function refreshAllFeedsImpl(
  force = false,
  startedAt: number = Date.now(),
): Promise<FeedRefreshSummary> {
  const settings = await getFeedSettingsImpl();
  const providers = await enabledProviders();
  const summary: FeedRefreshSummary = {
    refreshed: [],
    errors: [],
    processed: 0,
    skippedLocked: 0,
    skippedBudget: 0,
    snapshotsBuilt: 0,
    snapshotsSkipped: 0,
    durationMs: 0,
    cpu: { fetchParseMs: 0, dbWritesMs: 0, snapshotsMs: 0, totalMs: 0 },
    dbRoundTrips: 0,
    imagesConverted: 0,
    imagesFailed: 0,
    imagesCpuMs: 0,
    skippedBreaker: 0,
    breakerTripped: [],
    skippedRateLimited: 0,
  };
  const totalCpu = cpuMark();
  const metrics: RefreshMetrics = {
    fetchCpuMs: 0,
    dbWriteCpuMs: 0,
    dbRoundTrips: 0,
    imagesConverted: 0,
    imagesFailed: 0,
    imagesCpuMs: 0,
  };
  let snapshotCpuMs = 0;
  const round = (n: number) => Math.round(n * 10) / 10;
  const finish = () => {
    summary.durationMs = Date.now() - startedAt;
    summary.cpu = {
      fetchParseMs: round(metrics.fetchCpuMs),
      dbWritesMs: round(metrics.dbWriteCpuMs),
      snapshotsMs: round(snapshotCpuMs),
      totalMs: round(cpuSince(totalCpu)),
    };
    summary.dbRoundTrips = metrics.dbRoundTrips;
    summary.imagesConverted = metrics.imagesConverted;
    summary.imagesFailed = metrics.imagesFailed;
    summary.imagesCpuMs = Math.round(metrics.imagesCpuMs * 10) / 10;
    console.log(
      `[refreshAllFeedsImpl] run: processed=${summary.processed} refreshed=${summary.refreshed.length} ` +
        `errors=${summary.errors.length} skippedLocked=${summary.skippedLocked} skippedBudget=${summary.skippedBudget} ` +
        `skippedBreaker=${summary.skippedBreaker} skippedRateLimited=${summary.skippedRateLimited} breaker=[${summary.breakerTripped.join(",")}] ` +
        `snapshots=${summary.snapshotsBuilt} durationMs=${summary.durationMs} dbRoundTrips=${summary.dbRoundTrips} ` +
        `cpuMs total=${summary.cpu.totalMs} fetchParse=${summary.cpu.fetchParseMs} dbWrites=${summary.cpu.dbWritesMs} ` +
        `snapshots=${summary.cpu.snapshotsMs} images converted=${summary.imagesConverted} ` +
        `failed=${summary.imagesFailed} cpuMs=${summary.imagesCpuMs}`,
    );
    return summary;
  };
  if (!providers.length) return finish();

  const [{ data: cacheRows }, topCountries] = await Promise.all([
    // ONE read of every cache row, including the claim state (lock + cooldown), so rows that
    // claim_feed_refresh would reject are skipped here without calling the RPC.
    supabaseAdmin
      .from("offer_feed_cache")
      .select("country, provider_id, expires_at, consecutive_failures, last_attempt_at, lock_until"),
    topUserCountries(),
  ]);

  const now = Date.now();
  const providerById = new Map(providers.map((p) => [p.id, p]));
  const expiresByKey = new Map<string, number>();
  // Providers with any row that failed last time (consecutive_failures > 0) are refreshed LAST,
  // so healthy providers always finish inside the budget.
  const providersFailedLastRun = new Set<string>();
  const claimBlockedKeys = new Set<string>();
  for (const row of cacheRows ?? []) {
    const c = normalizeCountry(row.country);
    if (c) expiresByKey.set(`${row.provider_id}:${c}`, new Date(row.expires_at).getTime());
    if (c && claimWouldFail(row as unknown as Parameters<typeof claimWouldFail>[0])) {
      claimBlockedKeys.add(`${row.provider_id}:${c}`);
    }
    if (Number((row as { consecutive_failures?: number | null }).consecutive_failures ?? 0) > 0) {
      providersFailedLastRun.add(row.provider_id);
    }
  }
  const needsRefresh = (providerId: string, country: string) => {
    if (force) return true;
    const expiresAt = expiresByKey.get(`${providerId}:${country}`);
    return expiresAt === undefined || expiresAt <= now;
  };

  type RefreshTask = { provider: OfferProvider; country: string };
  const tasks: RefreshTask[] = [];
  const queued = new Set<string>();
  const enqueue = (provider: OfferProvider, country: string) => {
    const key = `${provider.id}:${country}`;
    if (provider.enabled === false) return; // disabled providers are never refreshed or claimed
    if (needsViewerIp(provider.slug)) return; // no viewer IP in the cron
    if (queued.has(key) || !needsRefresh(provider.id, country)) return;
    queued.add(key);
    // Locked by another instance or still in (backed-off) cooldown: the claim RPC would say no.
    if (claimBlockedKeys.has(key)) {
      summary.skippedLocked++;
      return;
    }
    tasks.push({ provider, country });
  };

  // 1) Default country + top signup countries: all providers.
  const priorityCountries = [
    ...new Set([normalizeCountry(settings.defaultCountry), ...topCountries].filter(Boolean) as string[]),
  ];
  for (const country of priorityCountries) {
    for (const provider of providers) enqueue(provider, country);
  }

  // 2) Remaining cache rows, most expired first.
  const rest = [...expiresByKey.entries()]
    .map(([key, expiresAt]) => {
      const [providerId = "", country = ""] = key.split(":");
      return { provider: providerById.get(providerId), country, expiresAt };
    })
    .filter((t): t is { provider: OfferProvider; country: string; expiresAt: number } =>
      Boolean(t.provider && t.country),
    )
    .sort((a, b) => a.expiresAt - b.expiresAt);
  for (const t of rest) enqueue(t.provider, t.country);

  // Stable partition: healthy providers first (keeping the order above), failed-last-run last.
  {
    const healthy = tasks.filter((t) => !providersFailedLastRun.has(t.provider.id));
    const failing = tasks.filter((t) => providersFailedLastRun.has(t.provider.id));
    tasks.length = 0;
    tasks.push(...healthy, ...failing);
  }

  // Per-run breaker: provider id -> timeout/network failures in THIS run.
  const runFailures = new Map<string, number>();
  // Provider id -> epoch ms until which this run does not try it again (request limit used up).
  const rateLimitedUntil = new Map<string, number>();

  // GemiAd allows 5 requests/min: space its requests 12 s apart (shared across workers).
  const gemiAdDelay = 12_000;
  let nextGemiAdAt = 0;

  const budgetLeft = () => Date.now() - startedAt < CRON_TIME_BUDGET_MS;
  let cursor = 0;
  let notStarted = 0;

  const worker = async () => {
    while (cursor < tasks.length) {
      if (!budgetLeft()) return;
      const task = tasks[cursor++];
      if (!task) return;
      const { provider, country } = task;

      if ((runFailures.get(provider.id) ?? 0) >= CRON_PROVIDER_BREAKER_FAILURES) {
        summary.skippedBreaker++;
        continue;
      }

      if ((rateLimitedUntil.get(provider.id) ?? 0) > Date.now()) {
        summary.skippedRateLimited++;
        continue;
      }

      if (provider.slug === "gemiad") {
        const wait = Math.max(0, nextGemiAdAt - Date.now());
        if (Date.now() + wait - startedAt >= CRON_TIME_BUDGET_MS) {
          // Skip only this GemiAd task; keep the worker going for other providers.
          // nextGemiAdAt is not advanced, so a skipped task does not push the schedule forward.
          notStarted++;
          continue;
        }
        // Reserve this GemiAd slot before waiting so other workers queue behind it.
        nextGemiAdAt = Math.max(Date.now(), nextGemiAdAt) + gemiAdDelay;
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }

      if (!(await claimFeedRefresh(provider.id, country))) {
        summary.skippedLocked++;
        continue;
      }

      summary.processed++;
      const result = await runClaimedRefresh(
        provider,
        country,
        settings,
        null,
        CRON_TASK_TIMEOUT_MS,
        metrics,
        CRON_PROVIDER_FETCH_TIMEOUT_MS,
      );
      if (!result.ok && result.rateLimited) {
        // Deferred, not an error: skip this provider's remaining rows for the rest of the window.
        rateLimitedUntil.set(provider.id, Date.now() + (result.retryAfterSeconds ?? 60) * 1000);
        summary.skippedRateLimited++;
        console.warn(`[refreshAllFeedsImpl] ${provider.slug} ${country} deferred: request limit reached (retry in ~${result.retryAfterSeconds}s)`);
        continue;
      }
      if (!result.ok) logRefreshFailure(provider, country, result);
      if (!result.ok && isTimeoutOrNetworkFailure(result.message)) {
        const n = (runFailures.get(provider.id) ?? 0) + 1;
        runFailures.set(provider.id, n);
        if (n === CRON_PROVIDER_BREAKER_FAILURES) {
          summary.breakerTripped.push(provider.slug);
          console.warn(`[refreshAllFeedsImpl] breaker: skipping remaining ${provider.slug} rows this run after ${n} timeouts/network errors`);
        }
      }
      if (result.ok) {
        summary.refreshed.push({ provider: provider.slug, country, count: result.count });
      } else {
        summary.errors.push({ provider: provider.slug, country, message: result.message });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CRON_CONCURRENCY, tasks.length) }, worker));

  summary.skippedBudget = Math.max(0, tasks.length - cursor) + notStarted;

  // Snapshots for the priority countries, only while time is left (see constants above).
  for (const country of priorityCountries) {
    if (Date.now() - startedAt >= SNAPSHOT_PHASE_DEADLINE_MS) {
      summary.snapshotsSkipped++;
      continue;
    }
    try {
      if (!(await claimSnapshotBuild(country))) {
        summary.snapshotsSkipped++;
        continue;
      }
      const snapCpu = cpuMark();
      await withTimeout(
        buildFeaturedSnapshot(country, settings, false),
        SNAPSHOT_BUILD_TIMEOUT_MS,
        `snapshot build for ${country} exceeded ${SNAPSHOT_BUILD_TIMEOUT_MS}ms`,
      );
      snapshotCpuMs += cpuSince(snapCpu);
      summary.snapshotsBuilt++;
    } catch (err) {
      summary.snapshotsSkipped++;
      console.error(
        `[refreshAllFeedsImpl] snapshot build failed for ${country}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Image backfill: LAST priority, after every provider refresh and snapshot of this run. Starts
  // only with >= 20 s of the 240 s start budget left; no new image starts once it is gone.
  const remaining = CRON_TIME_BUDGET_MS - (Date.now() - startedAt);
  if (remaining >= IMAGE_BACKFILL_MIN_REMAINING_MS) {
    try {
      const candidates = await loadImageBackfillCandidates(IMAGE_BACKFILL_LIMIT);
      const stats = await convertImageBatch(candidates, {
        concurrency: IMAGE_CONCURRENCY,
        stopStartingAt: startedAt + CRON_TIME_BUDGET_MS,
      });
      metrics.imagesConverted += stats.converted;
      metrics.imagesFailed += stats.failed;
      metrics.imagesCpuMs += stats.cpuMs;
    } catch (err) {
      console.error("[refreshAllFeedsImpl] image backfill failed:", err instanceof Error ? err.message : err);
    }
  }
  return finish();
}

/** Admin manual trigger: refresh one provider for one country (defaults to the default country). */
export async function adminRefreshProviderImpl(providerId: string, country?: string) {
  const settings = await getFeedSettingsImpl();
  const { data: provider, error } = await supabaseAdmin
    .from("offer_providers")
    .select("*")
    .eq("id", providerId)
    .maybeSingle();
  if (error) throw error;
  if (!provider) throw new Error("Provider not found.");
  if (!provider.enabled) throw new Error("Provider is disabled.");
  const target = normalizeCountry(country) ?? settings.defaultCountry;
  const list = await refreshProviderCountry(provider as unknown as OfferProvider, target, settings);

  // Clear assembled cache after provider sync
  await clearAssembledCache();

  return { provider: provider.slug, country: target, count: list.length };
}

/** Admin read: settings + per-network automation config + cache freshness snapshot. */
export async function getFeedAutomationImpl() {
  const [settings, providersRes, cacheRes] = await Promise.all([
    getFeedSettingsImpl(),
    supabaseAdmin
      .from("offer_providers")
      .select("id, name, slug, enabled, sync_status, sync_error, last_synced_at, sync_config")
      .order("name"),
    supabaseAdmin
      .from("offer_feed_cache")
      .select("provider_id, country, offer_count, last_synced_at, expires_at, sync_error")
      .order("last_synced_at", { ascending: false }),
  ]);
  if (providersRes.error) throw providersRes.error;

  const providers = (providersRes.data ?? []).map((p) => {
    const cfg = readNetworkFeedConfig(p.slug, p.sync_config as Record<string, unknown>);
    const hasAdapter = Boolean(getAdapter(p.slug));
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      enabled: p.enabled,
      syncStatus: p.sync_status,
      syncError: p.sync_error,
      lastSyncedAt: p.last_synced_at,
      maxOffers: cfg.maxOffers,
      weight: cfg.weight,
      hasAdapter,
    };
  });

  const cache = (cacheRes.data ?? []).map((c) => ({
    providerId: c.provider_id,
    country: c.country,
    offerCount: c.offer_count,
    lastSyncedAt: c.last_synced_at,
    expiresAt: c.expires_at,
    syncError: c.sync_error,
  }));

  return { settings, providers, cache };
}
