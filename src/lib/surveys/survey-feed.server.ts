/**
 * Survey Feed Server Logic
 * 
 * Fetches and aggregates surveys from CPX Research, TheoremReach, and Timewall.
 * All secrets stay server-side, never sent to client.
 */

import { createHash, createHmac } from "crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { postalCodeForNetwork } from "./postal-code";
import { ttlCache, ttlCacheByKey } from "../ttl-cache.server";
import { logRapidoReachFetch } from "./rapidoreach-fetch-log";

/**
 * Expected "no inventory" outcomes from a survey network (not bugs): logged at warn level and
 * returned as ok=false with the reason, same response shape as before.
 */
export class SurveyNetworkUnavailable extends Error {
  readonly expected = true;
}

const TR_NEGATIVE_TTL_MS = 60 * 60 * 1000;
/** TheoremReach countries that answered 422 "Country Not Enabled" (skip /surveys AND update_profile). */
const _trCountryNotEnabled = new Map<string, number>();
/** TheoremReach user+country pairs that returned no surveys (per user: inventory differs by user). */
const _trNoSurveys = new Map<string, number>();

function trCacheHit(map: Map<string, number>, key: string): boolean {
  const until = map.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  map.delete(key);
  return false;
}
function trCacheSet(map: Map<string, number>, key: string) {
  if (map.size > 5000) map.clear();
  map.set(key, Date.now() + TR_NEGATIVE_TTL_MS);
}
const isCountryNotEnabled = (status: number, body: string) =>
  status === 422 && /country\s+not\s+enabled/i.test(body);

/**
 * Check if surveys section and specific networks are enabled.
 */
export const getSurveySettings = ttlCache(30_000, loadSurveySettings);
/** Drop the cached settings (called after the admin saves them, on this instance). */
export const clearSurveySettingsCache = () => getSurveySettings.clear();

async function loadSurveySettings(): Promise<{
  sectionEnabled: boolean;
  cpxEnabled: boolean;
  theoremreachEnabled: boolean;
  timewallEnabled: boolean;
  /** Default OFF: needs the RapidoReach provider enabled + callback verified first. */
  rapidoreachEnabled: boolean;
}> {
  const { data } = await supabaseAdmin
    .from("app_settings")
    .select("key, value")
    .in("key", [
      "survey_section_enabled",
      "cpx_enabled",
      "theoremreach_enabled",
      "timewall_enabled",
      "rapidoreach_enabled",
    ]);

  const settings = (data ?? []).reduce(
    (acc, row) => {
      acc[row.key as string] = row.value === "true" || row.value === true;
      return acc;
    },
    {} as Record<string, boolean>,
  );

  return {
    sectionEnabled: settings.survey_section_enabled ?? true, // Default enabled
    cpxEnabled: settings.cpx_enabled ?? true,
    theoremreachEnabled: settings.theoremreach_enabled ?? true,
    timewallEnabled: settings.timewall_enabled ?? true,
    rapidoreachEnabled: settings.rapidoreach_enabled ?? false,
  };
}

/**
 * Check if network should be fetched (has env vars and is enabled).
 */
function canFetchNetwork(network: SurveyNetwork, settings: Awaited<ReturnType<typeof getSurveySettings>>): boolean {
  switch (network) {
    case "cpxresearch":
      if (!settings.cpxEnabled) return false;
      return Boolean(process.env.CPX_APP_ID && process.env.CPX_SECURE_HASH);
    case "theoremreach":
      if (!settings.theoremreachEnabled) return false;
      return Boolean(process.env.THEOREMREACH_API_KEY && process.env.THEOREMREACH_SECRET_KEY);
    case "timewall":
      if (!settings.timewallEnabled) return false;
      // Without the postback secret a completed survey could not be credited, so nothing is listed.
      return !!(process.env.TIMEWALL_SURVEY_API_KEY && process.env.TIMEWALL_SURVEY_SECRET_KEY);
    case "rapidoreach":
      if (!settings.rapidoreachEnabled) return false;
      return Boolean(process.env.RAPIDOREACH_APP_KEY);
    default:
      return false;
  }
}

const SURVEY_INVENTORY_LOG_WINDOW_MS = 30 * 60 * 1000;
/** Per-instance guard so parallel/repeat fetches on one instance skip the DB check entirely. */
const _surveyInventoryLoggedAt = new Map<string, number>();

/**
 * Log survey inventory to automation_logs for analytics.
 * ONE row per fetch with every network's count (previously one row per network, written in
 * parallel, which defeated the throttle). At most one row per user per 30 minutes.
 */
async function logSurveyInventory(params: {
  userId: string;
  country: string;
  hasProfile: boolean;
  networks: Array<{ network: SurveyNetwork; count: number; reason?: string }>;
}): Promise<void> {
  try {
    const now = Date.now();
    const lastLocal = _surveyInventoryLoggedAt.get(params.userId) ?? 0;
    if (now - lastLocal < SURVEY_INVENTORY_LOG_WINDOW_MS) return;
    // Claim the window on this instance before any await, so concurrent calls do not both insert.
    _surveyInventoryLoggedAt.set(params.userId, now);
    if (_surveyInventoryLoggedAt.size > 5000) _surveyInventoryLoggedAt.clear();

    // Other instances: check the DB for a row in the last 30 minutes.
    const windowStart = new Date(now - SURVEY_INVENTORY_LOG_WINDOW_MS).toISOString();
    const { data: recentLog } = await supabaseAdmin
      .from("automation_logs")
      .select("id")
      .eq("event_type", "survey_inventory")
      .eq("user_id", params.userId)
      .gte("created_at", windowStart)
      .limit(1)
      .maybeSingle();

    // Skip if already logged recently
    if (recentLog) {
      return;
    }

    // Insert log entry
    const context: Record<string, any> = {
      country: params.country,
      has_profile: params.hasProfile,
      total: params.networks.reduce((sum, n) => sum + n.count, 0),
      networks: params.networks.map((n) => (n.reason ? n : { network: n.network, count: n.count })),
    };

    await supabaseAdmin
      .from("automation_logs")
      .insert({
        event_type: "survey_inventory",
        user_id: params.userId,
        context,
      });
  } catch (err) {
    console.error("[survey-feed] Failed to log survey inventory:", err);
    // Don't throw - logging failure shouldn't break survey fetching
  }
}

export type SurveyNetwork = "cpxresearch" | "theoremreach" | "timewall" | "rapidoreach";

export type Survey = {
  id: string;
  network: SurveyNetwork;
  title: string;
  payoutUsd: number;
  loi: number; // Length of Interview in minutes
  rating?: number; // 0-5 scale
  conversionRate?: number; // 0-100 percentage
  entryLink: string;
  quotaIds?: number[]; // TheoremReach quota_ids
  /** Not a survey: the link opens the network's profile form (TimeWall prescreener). */
  isProfile?: boolean;
};

export type NetworkStatus = {
  network: SurveyNetwork;
  ok: boolean;
  count: number;
  reason?: string;
};

export type SurveyFeedParams = {
  userId: string;
  sessionId: string;
  ip: string;
  countryCode: string;
  userAgent: string;
  /** User city (from the platform geo header). Needed by RapidoReach; other networks ignore it. */
  city?: string | undefined;
  allowedNetworks: SurveyNetwork[];
  minPayoutUsd?: number;
  maxLoi?: number;
  profile?: {
    age: number;
    gender: "male" | "female";
    postalCode?: string;
    birthDate?: string; // ISO date for birthday calculations
    countryCode: string;
    updatedAt: string; // For cache versioning
  } | null;
};

export type SurveyFeedResult = {
  surveys: Survey[];
  networks: NetworkStatus[];
};

type CachedFeed = {
  surveys: Survey[];
  networks: NetworkStatus[];
  cachedAt: number;
  profileVersion: string | null; // Cache key includes profile updated_at
};

// Cache feeds per user for 120 seconds
const feedCache = new Map<string, CachedFeed>();
const CACHE_TTL = 120 * 1000; // 120 seconds

/**
 * Fetch surveys from all allowed networks and merge into one list.
 */
export async function fetchSurveyFeed(params: SurveyFeedParams): Promise<SurveyFeedResult> {
  const settings = await getSurveySettings();

  // Check if surveys section is enabled
  if (!settings.sectionEnabled) {
    return {
      surveys: [],
      networks: [
        {
          network: "cpxresearch",
          ok: false,
          count: 0,
          reason: "Surveys section is disabled",
        },
      ],
    };
  }

  const profileVersion = params.profile?.updatedAt ?? null;
  const cacheKey = `${params.userId}:${params.allowedNetworks.join(",")}:${profileVersion}`;
  const cached = feedCache.get(cacheKey);
  
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL && cached.profileVersion === profileVersion) {
    return {
      surveys: filterSurveys(cached.surveys, params),
      networks: cached.networks,
    };
  }

  const allSurveys: Survey[] = [];
  const networks: NetworkStatus[] = [];

  // Fetch from each allowed network in parallel (only if enabled and has env vars)
  const promises = params.allowedNetworks
    .filter((network) => canFetchNetwork(network, settings))
    .map(async (network) => {
      try {
        let surveys: Survey[];
        switch (network) {
          case "cpxresearch":
            surveys = await fetchCPXSurveys(params);
            break;
          case "theoremreach":
            surveys = await fetchTheoremReachSurveys(params);
            break;
          case "timewall":
            surveys = await fetchTimewallSurveys(params);
            break;
          case "rapidoreach":
            surveys = await fetchRapidoReachSurveys(params);
            break;
          default:
            surveys = [];
        }
        return { network, surveys, ok: true, reason: undefined };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (error instanceof SurveyNetworkUnavailable) {
          console.warn(`[survey-feed] ${network} unavailable:`, reason);
        } else {
          console.error(`[survey-feed] ${network} failed:`, reason);
        }
        return { network, surveys: [], ok: false, reason };
      }
    });

  // Add status for disabled/missing networks
  for (const network of params.allowedNetworks) {
    if (!canFetchNetwork(network, settings)) {
      let reason: string;
      if (network === "cpxresearch" && !settings.cpxEnabled) reason = "CPX disabled";
      else if (network === "theoremreach" && !settings.theoremreachEnabled)
        reason = "TheoremReach disabled";
      else if (network === "timewall" && !settings.timewallEnabled) reason = "Timewall disabled";
      else if (network === "rapidoreach" && !settings.rapidoreachEnabled) reason = "RapidoReach disabled";
      else reason = "Missing env vars";

      networks.push({ network, ok: false, count: 0, reason });
    }
  }

  const results = await Promise.all(promises);
  
  for (const result of results) {
    allSurveys.push(...result.surveys);
    networks.push({
      network: result.network,
      ok: result.ok,
      count: result.surveys.length,
      reason: result.reason,
    });
  }

  // Log inventory for analytics: one row for all networks, at most once per 30 min per user.
  void logSurveyInventory({
    userId: params.userId,
    country: params.countryCode,
    hasProfile: params.profile !== null,
    networks: results.map((result) => ({
      network: result.network,
      count: result.surveys.length,
      ...(result.surveys.length === 0 && result.reason ? { reason: result.reason } : {}),
    })),
  });

  // Don't cache empty or failed results
  const hasData = allSurveys.length > 0 || networks.some(n => n.ok);
  if (hasData) {
    feedCache.set(cacheKey, {
      surveys: allSurveys,
      networks,
      cachedAt: Date.now(),
      profileVersion,
    });
  }

  return {
    surveys: filterSurveys(allSurveys, params),
    networks,
  };
}

/**
 * Apply min_payout_usd and max_loi filters.
 */
function filterSurveys(surveys: Survey[], params: SurveyFeedParams): Survey[] {
  let filtered = surveys;

  if (params.minPayoutUsd != null && params.minPayoutUsd > 0) {
    filtered = filtered.filter((s) => s.isProfile || s.payoutUsd >= params.minPayoutUsd!);
  }

  if (params.maxLoi != null && params.maxLoi > 0) {
    filtered = filtered.filter((s) => s.loi <= params.maxLoi!);
  }

  return filtered;
}

/**
 * Fetch CPX Research surveys.
 * 
 * GET https://live-api.cpx-research.com/api/get-surveys.php
 * Params: app_id, ext_user_id, subid_1 (session), output_method=api, ip_user, user_agent, limit, secure_hash
 * Hash: md5(ext_user_id + "-" + secret)
 */
async function fetchCPXSurveys(params: SurveyFeedParams): Promise<Survey[]> {
  const appId = process.env.CPX_APP_ID;
  const secret = process.env.CPX_SECURE_HASH;

  if (!appId || !secret) {
    const missing = [];
    if (!appId) missing.push("CPX_APP_ID");
    if (!secret) missing.push("CPX_SECURE_HASH");
    console.error(`[survey-feed] CPX missing env vars: ${missing.join(", ")}`);
    throw new Error(`Missing env: ${missing.join(", ")}`);
  }

  const secureHash = createHash("md5")
    .update(`${params.userId}-${secret}`)
    .digest("hex");

  const url = new URL("https://live-api.cpx-research.com/api/get-surveys.php");
  url.searchParams.set("app_id", appId);
  url.searchParams.set("ext_user_id", params.userId);
  url.searchParams.set("subid_1", params.sessionId);
  url.searchParams.set("output_method", "api");
  url.searchParams.set("ip_user", params.ip);
  url.searchParams.set("user_agent", params.userAgent); // Pass raw user agent, searchParams handles encoding
  url.searchParams.set("limit", "12");
  url.searchParams.set("secure_hash", secureHash);

  // Add profile data if available
  if (params.profile) {
    url.searchParams.set("main_info", "true");
    url.searchParams.set("gender", params.profile.gender === "male" ? "m" : "f");
    url.searchParams.set("user_country_code", params.profile.countryCode);
    
    const profileKeys = ["main_info", "gender", "user_country_code"];
    
    const cpxZip = postalCodeForNetwork(params.profile.postalCode, params.profile.countryCode);
    if (cpxZip) {
      url.searchParams.set("zip_code", cpxZip);
      profileKeys.push("zip_code");
    }
    // Pass birthday only if birth_date exists
    if (params.profile.birthDate) {
      const birth = new Date(params.profile.birthDate);
      url.searchParams.set("birthday_day", String(birth.getDate()));
      url.searchParams.set("birthday_month", String(birth.getMonth() + 1)); // 1-12
      url.searchParams.set("birthday_year", String(birth.getFullYear()));
      profileKeys.push("birthday_day", "birthday_month", "birthday_year");
    }
    
    console.log(`[survey-feed] CPX profile params sent: ${profileKeys.join(", ")}`);
  } else {
    console.log(`[survey-feed] CPX no profile data available`);
  }

  const response = await fetch(url.toString());
  
  console.log(`[survey-feed] CPX HTTP ${response.status}`);
  
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error(`[survey-feed] CPX error body:`, body.substring(0, 200));
    throw new Error(`HTTP ${response.status}${body ? `: ${body.substring(0, 100)}` : ""}`);
  }

  const data = await response.json();
  const surveys = data.surveys || [];

  console.log(`[survey-feed] CPX returned ${surveys.length} surveys (status: ${data.status}, count_available: ${data.count_available_surveys})`);

  return surveys.map((s: any) => ({
    id: String(s.id),
    network: "cpxresearch" as const,
    title: s.title || `Survey ${s.id}`,
    payoutUsd: Number(s.payout_publisher_usd || 0),
    loi: Number(s.loi || 0),
    rating: Number(s.statistics_rating_avg || 0),
    conversionRate: Number(s.conversion_rate || 0),
    entryLink: s.href || "",
  }));
}

/**
 * Provider config row (reward multiplier, enabled gate), cached 60 s per instance. Read on every survey
 * fetch otherwise; admin edits show up everywhere within the TTL.
 */
const getSurveyProviderRow = ttlCacheByKey(60_000, async (slug: string) => {
  const { data } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("app_id, enabled, status, reward_multiplier")
    .eq("slug", slug)
    .maybeSingle();
  return data as { app_id: string | null; enabled: boolean | null; status: string | null; reward_multiplier: number | null } | null;
});

/** Test/admin hook: forget cached provider rows. */
export const clearSurveyProviderRowCache = () => getSurveyProviderRow.clear();

/**
 * Fetch TimeWall surveys (Survey API placement, separate from the TimeWall offerwall).
 *
 * POST https://api.timewall.io/get-surveys   Authorization: Bearer TIMEWALL_SURVEY_API_KEY (server only)
 * Body: uid, ip, user_agent (the END USER's), limit, provider.
 * Reply: { success, prescreener_required, surveys: [{ id, loi, usd_rate, currency_amount, link }] }
 *  - usd_rate is taken as the publisher amount in USD; the user figure is usd_rate x reward_multiplier.
 *    Credit comes from the postback (revenue x reward_multiplier), never from this list.
 *  - prescreener_required: every link is the profile form, so ONE "complete your profile" entry is returned.
 */
export async function fetchTimewallSurveys(params: SurveyFeedParams): Promise<Survey[]> {
  const apiKey = process.env.TIMEWALL_SURVEY_API_KEY;
  if (!apiKey) throw new Error("Missing env: TIMEWALL_SURVEY_API_KEY");
  if (!params.ip || !params.userAgent) throw new SurveyNetworkUnavailable("Missing user IP or user agent");

  const provider = await getSurveyProviderRow("timewall");
  if (!provider?.enabled || provider.status === "disabled") {
    throw new SurveyNetworkUnavailable("TimeWall provider is not enabled");
  }
  const multiplier = Number(provider.reward_multiplier) || 0.8;

  const response = await fetch("https://api.timewall.io/get-surveys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ uid: params.userId, ip: params.ip, user_agent: params.userAgent, limit: 10, provider: "all" }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await response.json().catch(() => null)) as {
    success?: boolean;
    prescreener_required?: boolean;
    surveys?: Array<Record<string, unknown>>;
  } | null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (data?.success !== true) throw new Error("TimeWall bad response");

  const list = (data.surveys ?? []).filter(
    (s) => typeof s["link"] === "string" && (s["link"] as string).startsWith("https://"),
  );
  if (list.length === 0) throw new SurveyNetworkUnavailable("No surveys for this user/country");

  if (data.prescreener_required === true) {
    return [
      {
        id: "timewall-profile",
        network: "timewall",
        title: "Complete your profile",
        payoutUsd: 0,
        loi: 0,
        entryLink: list[0]!["link"] as string,
        isProfile: true,
      },
    ];
  }

  return list.map((s) => {
    const usd = Number(s["usd_rate"]);
    const loi = Number(s["loi"] ?? 0);
    return {
      id: String(s["id"] ?? ""),
      network: "timewall" as const,
      title: `${Number.isFinite(loi) ? loi : 0} min survey`,
      payoutUsd: Number.isFinite(usd) ? usd * multiplier : 0,
      loi: Number.isFinite(loi) ? loi : 0,
      entryLink: s["link"] as string,
    };
  });
}

/**
 * Fetch RapidoReach surveys (Survey API).
 *
 * POST https://www.rapidoreach.com/getallsurveys-api   header X-RapidoReach-Api-Key (server only)
 * Body: UserId, AppId, IpAddress, City, CountryLanguageCode (required) + DateOfBirth / Gender / ZipCode
 * (only when the user filled the survey profile, so a user without a profile still gets basic surveys).
 * Reply: ErrorCode SUCCESS + Data[] (SurveyNumber, SurveyUrl, Reward, LOI, CPI, MatchingPercentage ...).
 *
 *  - SurveyUrl is user-bound and is returned UNCHANGED as entryLink (never the internal `Link`).
 *  - Credit comes from the S2S callback (processSdkPostback / rapidoreach adapter), not from this list.
 *    So nothing is listed unless the RapidoReach provider row is enabled: otherwise users would finish
 *    surveys and the callback would be rejected.
 *  - CPI is the publisher amount in USD; the user-facing figure is CPI x provider reward_multiplier.
 */
export async function fetchRapidoReachSurveys(params: SurveyFeedParams): Promise<Survey[]> {
  const apiKey = process.env.RAPIDOREACH_APP_KEY;
  if (!apiKey) throw new Error("Missing env: RAPIDOREACH_APP_KEY");
  if (!/^[A-Z]{2}$/.test(params.countryCode)) {
    throw new Error(`Invalid country code: ${params.countryCode}`);
  }
  const city = params.city?.trim();
  if (!city) throw new SurveyNetworkUnavailable("City unknown");

  const provider = await getSurveyProviderRow("rapidoreach");
  const appId = provider?.app_id?.trim();
  if (!appId) throw new Error("RapidoReach app id is not configured");
  if (!provider?.enabled || provider.status === "disabled") {
    throw new SurveyNetworkUnavailable("RapidoReach provider is not enabled");
  }
  const multiplier = Number(provider.reward_multiplier) || 0.8;

  const body: Record<string, string> = {
    UserId: params.userId,
    AppId: appId,
    IpAddress: params.ip,
    City: city,
    CountryLanguageCode: `ENG-${params.countryCode}`,
  };
  if (params.profile) {
    if (params.profile.birthDate) body["DateOfBirth"] = String(params.profile.birthDate).slice(0, 10);
    body["Gender"] = params.profile.gender === "male" ? "M" : "F";
    const zip = postalCodeForNetwork(params.profile.postalCode, params.countryCode, params.profile.countryCode);
    if (zip) body["ZipCode"] = zip;
  }

  let response: Response;
  try {
    response = await fetch("https://www.rapidoreach.com/getallsurveys-api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-RapidoReach-Api-Key": apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    // Network error / timeout: log it as "error" (no message, nothing sensitive), then fail as before.
    logRapidoReachFetch({ userId: params.userId, country: params.countryCode, code: null, surveyCount: 0 });
    throw err;
  }
  const data = (await response.json().catch(() => null)) as {
    ErrorCode?: string;
    Data?: Array<Record<string, unknown>>;
  } | null;
  const code = data?.ErrorCode ?? "";
  // One light log line per user per hour: user id, country, result, survey count (no IP / keys / UID).
  const logResult = (surveyCount: number) =>
    logRapidoReachFetch({ userId: params.userId, country: params.countryCode, code, surveyCount });

  if (!response.ok) {
    logResult(0);
    // Validation paths answer HTTP 400 with an ErrorCode: the user/country simply has no surveys.
    if (response.status === 400 && (code === "INVALID_PROFILE" || code === "COUNTRY_LANGUAGE_UNSUPPORTED")) {
      throw new SurveyNetworkUnavailable(code);
    }
    throw new Error(`HTTP ${response.status}${code ? `: ${code}` : ""}`);
  }
  if (code === "NOT_FOUND" || code === "FRAUD_BLOCKED") {
    logResult(0);
    throw new SurveyNetworkUnavailable(code === "NOT_FOUND" ? "No surveys for this user/country" : "User not eligible");
  }
  if (code !== "SUCCESS") {
    logResult(0);
    throw new Error(`RapidoReach ${code || "bad response"}`);
  }

  const surveys: Survey[] = [];
  for (const s of data?.Data ?? []) {
    const url = typeof s["SurveyUrl"] === "string" ? s["SurveyUrl"] : "";
    if (!url.startsWith("https://")) continue; // only the exact user-bound URL we were given
    const cpi = Number(s["CPI"]);
    const loi = Number(s["LOI"] ?? 0);
    const match = Number(s["MatchingPercentage"]);
    surveys.push({
      id: String(s["SurveyNumber"] ?? ""),
      network: "rapidoreach",
      title: `${loi} min survey`,
      payoutUsd: Number.isFinite(cpi) ? cpi * multiplier : 0,
      loi: Number.isFinite(loi) ? loi : 0,
      ...(Number.isFinite(match) ? { conversionRate: match } : {}),
      entryLink: url,
    });
  }
  logResult(surveys.length);
  if (surveys.length === 0) throw new SurveyNetworkUnavailable("No surveys for this user/country");
  return surveys;
}

/**
 * Update TheoremReach profile with user demographics.
 * POST https://api.theoremreach.com/api/publishers/v1/update_profile
 * Body: { user_id, ip, country_code, attributes: { postal_code, facet_hash: { "1": [age], "2": [100|101] } } }
 * Sign: HMAC-SHA1(secret, URL + raw_body)
 */
async function updateTheoremReachProfile(
  params: SurveyFeedParams,
  apiKey: string,
  secret: string,
): Promise<void> {
  if (!params.profile) return;

  const baseUrl = "https://api.theoremreach.com/api/publishers/v1/update_profile";
  const url = new URL(baseUrl);
  url.searchParams.set("api_key", apiKey);

  // Build body matching TheoremReach docs EXACTLY
  // Doc: { "user": { "user_id": 123, "ip": "...", "country_code": "...", "attributes": {...} } }
  const body = {
    user: {
      user_id: params.userId,
      ip: params.ip,
      country_code: params.countryCode,
      attributes: {
        facet_hash: {
          "1": [String(params.profile.age)], // Age
          "2": [params.profile.gender === "male" ? "100" : "101"], // Gender
        },
      } as Record<string, any>,
    },
  };

  // Add postal_code only when valid for this country (invalid -> 422 "Invalid Postal Code")
  const postal = postalCodeForNetwork(params.profile.postalCode, params.countryCode, params.profile.countryCode);
  if (postal) {
    body.user.attributes.postal_code = postal;
  }

  const rawBody = JSON.stringify(body);
  const signaturePayload = url.toString() + rawBody;
  const hash = signTheoremReachUrl(signaturePayload, secret);
  url.searchParams.set("hash", hash);

  try {
    const response = await fetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rawBody,
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      if (isCountryNotEnabled(response.status, errorBody)) {
        trCacheSet(_trCountryNotEnabled, params.countryCode);
        console.warn(`[survey-feed] TheoremReach country not enabled: ${params.countryCode} (skipping for 1 h)`);
        return;
      }
      if (response.status === 422) {
        console.warn(`[survey-feed] TheoremReach update_profile 422: ${errorBody.substring(0, 120)}`);
        return;
      }
      // Log request body keys (no values) for debugging
      const bodyKeys = Object.keys(body.user);
      const attrKeys = Object.keys(body.user.attributes);
      console.error(
        `[survey-feed] TheoremReach update_profile ${response.status} error. ` +
        `Body structure: user.{${bodyKeys.join(", ")}}. ` +
        `Attributes: {${attrKeys.join(", ")}}. ` +
        `Error: ${errorBody.substring(0, 200)}`
      );
      // Don't throw - profile update failure shouldn't block survey fetching
    }
  } catch (err) {
    console.error(`[survey-feed] TheoremReach update_profile failed:`, err);
    // Don't throw - profile update failure shouldn't block survey fetching
  }
}

/**
 * Fetch TheoremReach surveys.
 * 
 * GET https://api.theoremreach.com/api/publishers/v1/surveys
 * Real response fields per docs:
 * - campaign_id, quota_id, quota_ids[], rank, buyer_id
 * - loi, cpi (USD, needs multiplier), incidence, attempts_count, completes_count
 * - rating_count, average_rating, entry_link (UNSIGNED)
 * 
 * We must sign the entry_link ourselves before returning.
 */
async function fetchTheoremReachSurveys(params: SurveyFeedParams): Promise<Survey[]> {
  const apiKey = process.env.THEOREMREACH_API_KEY;
  const secret = process.env.THEOREMREACH_SECRET_KEY;

  if (!apiKey || !secret) {
    const missing = [];
    if (!apiKey) missing.push("THEOREMREACH_API_KEY");
    if (!secret) missing.push("THEOREMREACH_SECRET_KEY");
    console.error(`[survey-feed] TheoremReach missing env vars: ${missing.join(", ")}`);
    throw new Error(`Missing env: ${missing.join(", ")}`);
  }

  // Validate country code
  if (!/^[A-Z]{2}$/.test(params.countryCode)) {
    throw new Error(`Invalid country code: ${params.countryCode}`);
  }

  // Known-negative results (1 h): no update_profile, no /surveys call.
  if (trCacheHit(_trCountryNotEnabled, params.countryCode)) {
    throw new SurveyNetworkUnavailable("Country Not Enabled");
  }
  const noSurveysKey = `${params.userId}:${params.countryCode}`;
  if (trCacheHit(_trNoSurveys, noSurveysKey)) {
    throw new SurveyNetworkUnavailable("No surveys for this user/country");
  }

  // Get reward multiplier from provider settings
  const provider = await getSurveyProviderRow("theoremreach");

  const rewardMultiplier = provider?.reward_multiplier ?? 0.8;

  // Call update_profile if profile data is available
  if (params.profile) {
    await updateTheoremReachProfile(params, apiKey, secret);
    // update_profile may have just learned the country is not enabled
    if (trCacheHit(_trCountryNotEnabled, params.countryCode)) {
      throw new SurveyNetworkUnavailable("Country Not Enabled");
    }
  }

  // Build URL for /surveys request (use correct Publisher API v1 endpoint)
  const baseUrl = "https://api.theoremreach.com/api/publishers/v1/surveys";
  const url = new URL(baseUrl);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("user_id", params.userId);
  url.searchParams.set("ip", params.ip); // Required by TheoremReach API
  url.searchParams.set("country_code", params.countryCode);

  // Sign the /surveys request URL
  const urlToSign = url.toString();
  const requestHash = signTheoremReachUrl(urlToSign, secret);
  url.searchParams.set("hash", requestHash);

  const response = await fetch(url.toString());
  
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    if (isCountryNotEnabled(response.status, body)) {
      trCacheSet(_trCountryNotEnabled, params.countryCode);
      throw new SurveyNetworkUnavailable("Country Not Enabled");
    }
    console.error(`[survey-feed] TheoremReach error body:`, body.substring(0, 200));
    const reason = response.status === 401 
      ? "HTTP 401 (Publisher API not enabled or bad hash)"
      : response.status === 403
      ? "HTTP 403"
      : `HTTP ${response.status}`;
    throw new Error(`${reason}${body ? `: ${body.substring(0, 100)}` : ""}`);
  }

  const data = await response.json();
  const surveys = data.surveys || [];

  if (surveys.length === 0) {
    trCacheSet(_trNoSurveys, noSurveysKey);
    throw new SurveyNetworkUnavailable("No surveys for this user/country");
  }

  return surveys.map((s: any) => {
    const campaignId = s.campaign_id;
    const loi = Number(s.loi || 0);
    const cpi = Number(s.cpi || 0); // USD from TheoremReach
    // NOTE: cpi semantics must be verified against real postback - may need adjustment
    const payoutUsd = cpi * rewardMultiplier;
    const rating = Number(s.average_rating || 0);
    const quotaIds = Array.isArray(s.quota_ids) ? s.quota_ids : [];
    
    // Sign the entry_link
    let entryLink = s.entry_link || "";
    if (entryLink) {
      entryLink = signTheoremReachEntryLink(entryLink, secret, params);
    }

    return {
      id: String(campaignId),
      network: "theoremreach" as const,
      title: `${loi} min survey`,
      payoutUsd,
      loi,
      rating,
      entryLink,
      quotaIds,
    };
  });
}

/**
 * Sign a TheoremReach URL (for /surveys request or entry_link).
 * Hash: base64url(HMAC-SHA1(secret, fullUrlWithoutHash))
 */
function signTheoremReachUrl(url: string, secret: string): string {
  const signature = createHmac("sha1", secret)
    .update(url)
    .digest(); // Raw binary

  // Base64url encoding: replace + with -, / with _, remove =
  return signature
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

/**
 * Sign TheoremReach entry_link.
 * entry_link already contains api_key, user_id, survey_id, quota_ids[].
 * Optionally append demographics, then compute and append &hash=<hash> LAST.
 */
function signTheoremReachEntryLink(
  entryLink: string,
  secret: string,
  params: SurveyFeedParams,
): string {
  let urlWithProfile = entryLink;

  // Append profile params if available
  if (params.profile) {
    const profileUrl = new URL(urlWithProfile);
    // Add age as question_1[]=<value>
    profileUrl.searchParams.append("question_1[]", String(params.profile.age));
    // Add gender as question_2[]=100 (male) or question_2[]=101 (female)
    const genderCode = params.profile.gender === "male" ? "100" : "101";
    profileUrl.searchParams.append("question_2[]", genderCode);
    // Add postal_code only when valid (previously sent the literal "undefined" when missing)
    const postal = postalCodeForNetwork(params.profile.postalCode, params.countryCode, params.profile.countryCode);
    if (postal) profileUrl.searchParams.set("postal_code", postal);
    urlWithProfile = profileUrl.toString();
  }

  // Compute hash and append LAST
  const hash = signTheoremReachUrl(urlWithProfile, secret);
  const separator = urlWithProfile.includes("?") ? "&" : "?";
  return `${urlWithProfile}${separator}hash=${hash}`;
}

