import { supabaseAdmin } from "@/integrations/supabase/client.server";

import { openModeOf } from "./open-mode";
import type { PublicSdkOfferwallProvider, SdkOfferwallProvider, SdkProviderInput } from "./types";
import {
  OFFERWALL_HOME_CARDS_KEY,
  OFFERWALL_HOME_CARDS_MAX,
  OFFERWALL_HOME_CARDS_MIN,
  normalizeOfferwallHomeCards,
} from "./home-cards";
import { getSdkAdapter, listSdkAdapterSlugs } from "./registry.server";

const COLUMNS = "*";

// 60 s in-memory cache: Home asks for this on every open.
let _homeCardsCache: { value: number; expires: number } | null = null;

/** Offerwall cards shown on Home / Offers before "View All" (admin setting, default 6). */
export async function getOfferwallHomeCardsImpl(): Promise<number> {
  if (_homeCardsCache && _homeCardsCache.expires > Date.now()) return _homeCardsCache.value;
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("value")
    .eq("key", OFFERWALL_HOME_CARDS_KEY)
    .maybeSingle();
  if (error) throw error;
  const value = normalizeOfferwallHomeCards((data as { value?: unknown } | null)?.value);
  _homeCardsCache = { value, expires: Date.now() + 60_000 };
  return value;
}

export async function setOfferwallHomeCardsImpl(cards: number): Promise<number> {
  if (!Number.isInteger(cards) || cards < OFFERWALL_HOME_CARDS_MIN || cards > OFFERWALL_HOME_CARDS_MAX) {
    throw new Error(`Cards must be a whole number from ${OFFERWALL_HOME_CARDS_MIN} to ${OFFERWALL_HOME_CARDS_MAX}.`);
  }
  const { error } = await supabaseAdmin
    .from("app_settings")
    .upsert({ key: OFFERWALL_HOME_CARDS_KEY, value: cards } as never, { onConflict: "key" });
  if (error) throw error;
  _homeCardsCache = null;
  return cards;
}

/** Admin: full provider configuration list, ordered for the wall. */
export async function listSdkProvidersImpl(): Promise<
  (SdkOfferwallProvider & { hasAdapter: boolean })[]
> {
  const { data, error } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select(COLUMNS)
    .order("display_order", { ascending: true })
    .order("name", { ascending: true });
  if (error) throw error;
  return ((data ?? []) as unknown as SdkOfferwallProvider[]).map((p) => ({
    ...p,
    hasAdapter: Boolean(getSdkAdapter(p.slug)),
  }));
}

export function listSdkAdaptersImpl() {
  return { slugs: listSdkAdapterSlugs() };
}

/** App-facing list — safe fields only, enabled providers in display order.
 *  Includes lock state computed server-side in UTC so the client can render
 *  locked/unlocked cards without any additional round-trips.
 */
export async function listPublicSdkProvidersImpl(
  limit?: number,
  userId?: string,
): Promise<PublicSdkOfferwallProvider[]> {
  let query = supabaseAdmin
    .from("sdk_offerwall_providers")
    .select(
      "id, slug, name, tagline, logo_url, platforms, integration_type, status, display_order, app_id, lock_type, unlock_at, required_lifetime_earned, extra_config",
    )
    .eq("enabled", true)
    .order("display_order", { ascending: true })
    .order("name", { ascending: true });
  if (typeof limit === "number") query = query.limit(limit);
  const { data, error } = await query;
  if (error) throw error;

  let lifetimeEarned = 0;
  if (userId) {
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("lifetime_earned")
      .eq("id", userId)
      .maybeSingle();
    lifetimeEarned = Number(profile?.lifetime_earned ?? 0);
  }

  const { computeLockState } = await import("../lock-state");

  return (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const lockType = ((r["lock_type"] as string | null) ?? "none") as "none" | "time" | "earning";
    const unlockAt = (r["unlock_at"] as string | null) ?? null;
    const requiredLifetimeEarned =
      r["required_lifetime_earned"] != null ? Number(r["required_lifetime_earned"]) : null;
    const lockState = userId
      ? computeLockState(lockType, unlockAt, requiredLifetimeEarned, lifetimeEarned)
      : { is_locked: false, unlock_reason: null };
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      tagline: row.tagline,
      logoUrl: row.logo_url,
      platforms: row.platforms,
      integrationType: row.integration_type,
      status: row.status,
      appId: row.app_id,
      displayOrder: row.display_order,
      openMode: openModeOf(r["extra_config"]),
      lockType,
      unlockAt,
      requiredLifetimeEarned,
      isLocked: lockState.is_locked,
      unlockReason: lockState.unlock_reason,
    };
  });
}

function toRow(input: SdkProviderInput) {
  return {
    slug: input.slug,
    name: input.name,
    tagline: input.tagline,
    lock_type: input.lockType ?? "none",
    unlock_at: input.lockType === "time" ? (input.unlockAt ?? null) : null,
    required_lifetime_earned:
      input.lockType === "earning" ? (input.requiredLifetimeEarned ?? null) : null,
    logo_url: input.logoUrl ?? null,
    enabled: input.enabled,
    display_order: input.displayOrder,
    platforms: input.platforms,
    integration_type: input.integrationType,
    sdk_version: input.sdkVersion ?? null,
    app_id: input.appId ?? null,
    placement_id: input.placementId ?? null,
    publisher_id: input.publisherId ?? null,
    extra_config: input.extraConfig as never,
    secret_refs: input.secretRefs as never,
    currency_name: input.currencyName,
    currency_per_usd: input.currencyPerUsd,
    reward_multiplier: input.rewardMultiplier,
    min_reward: input.minReward,
    max_reward: input.maxReward ?? null,
    rounding_mode: input.roundingMode,
    postback_path: input.postbackPath ?? null,
    postback_auth_mode: input.postbackAuthMode,
    postback_signature_secret_ref: input.postbackSignatureSecretRef ?? null,
    postback_ip_allowlist: input.postbackIpAllowlist,
    transaction_id_param: input.transactionIdParam,
    user_id_param: input.userIdParam,
    reward_param: input.rewardParam,
    user_identity_mode: input.userIdentityMode,
    user_identity_salt_ref: input.userIdentitySaltRef ?? null,
    dedupe_strategy: input.dedupeStrategy,
    dedupe_window_hours: input.dedupeWindowHours,
    status: input.status,
    notes: input.notes,
    metadata: input.metadata as never,
  };
}

export async function upsertSdkProviderImpl(input: SdkProviderInput) {
  const row = toRow(input);
  if (input.id) {
    const { data, error } = await supabaseAdmin
      .from("sdk_offerwall_providers")
      .update(row)
      .eq("id", input.id)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    return { id: data?.id ?? input.id };
  }
  const { data, error } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .insert(row)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  return { id: data?.id ?? "" };
}

export async function updateSdkProviderControlsImpl(input: {
  id: string;
  enabled?: boolean | undefined;
  displayOrder?: number | undefined;
  status?: string | undefined;
}) {
  const patch: Record<string, unknown> = {};
  if (input.enabled !== undefined) patch["enabled"] = input.enabled;
  if (input.displayOrder !== undefined) patch["display_order"] = input.displayOrder;
  if (input.status !== undefined) patch["status"] = input.status;
  if (Object.keys(patch).length === 0) return { ok: true };
  const { error } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .update(patch as never)
    .eq("id", input.id);
  if (error) throw error;
  return { ok: true };
}

export async function deleteSdkProviderImpl(id: string) {
  const { error } = await supabaseAdmin.from("sdk_offerwall_providers").delete().eq("id", id);
  if (error) throw error;
  return { ok: true };
}

/** Signed upload URL to the public offerwall-assets bucket for admin logo uploads.
 *  Identical logic to requestBannerUploadUrlImpl — only the bucket name differs.
 */
export async function requestOfferwallLogoUploadUrlImpl(userId: string, filename: string) {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  const path = `${userId}/${Date.now()}-${safe}`;
  const { data, error } = await supabaseAdmin.storage
    .from("offerwall-assets")
    .createSignedUploadUrl(path);
  if (error || !data) {
    throw new Error(error?.message ?? "Could not create upload URL.");
  }
  const publicUrl = supabaseAdmin.storage.from("offerwall-assets").getPublicUrl(path).data
    .publicUrl as string;
  return {
    path,
    uploadUrl: data.signedUrl ?? (data as Record<string, string>).signed_url ?? "",
    token: data.token ?? "",
    publicUrl,
  };
}

/** Admin: recent conversion records (empty until a real adapter is added). */
export async function listSdkConversionsImpl(input: {
  providerId?: string | undefined;
  limit: number;
}) {
  let query = supabaseAdmin
    .from("sdk_offerwall_conversions")
    .select(
      "id, provider_id, user_id, provider_transaction_id, currency_amount, reward_amount, status, received_at",
    )
    .order("received_at", { ascending: false })
    .limit(input.limit);
  if (input.providerId) query = query.eq("provider_id", input.providerId);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/**
 * Generate a signed URL for offerwall.me with user identity signature.
 * Uses the authenticated userId from context (never accepts from client).
 * Signature format: HMAC-SHA256(secret, "offerwall-user-v1\n{apiKey}\n{userId}\n{expires}")
 */
export async function getOfferwallMeSignedUrlImpl(userId: string): Promise<string> {
  // Read the app_id (API key) from the offerwallme provider row
  const { data: provider, error: providerError } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("app_id")
    .eq("slug", "offerwallme")
    .maybeSingle();

  if (providerError) {
    throw providerError;
  }
  if (!provider?.app_id) {
    throw new Error("offerwall.me provider not configured (missing app_id)");
  }

  const apiKey = provider.app_id.trim();

  // Read the secret from environment (server-only)
  const secret = process.env["OFFERWALLME_SECRET_KEY"]?.trim();
  if (!secret) {
    throw new Error("Environment variable OFFERWALLME_SECRET_KEY is not configured");
  }

  // Generate expiry (1 hour from now)
  const expires = Math.floor(Date.now() / 1000) + 3600;

  // Build the message (literal newlines, no trailing newline)
  const message = `offerwall-user-v1\n${apiKey}\n${userId}\n${expires}`;

  // Generate HMAC-SHA256 signature
  const crypto = await import("crypto");
  const signature = crypto.createHmac("sha256", secret).update(message, "utf8").digest("hex");

  // Build the signed URL
  const signedUrl = `https://offerwall.me/offerwall/${encodeURIComponent(apiKey)}/${encodeURIComponent(userId)}?identityExpires=${expires}&identitySignature=${signature}`;

  return signedUrl;
}

/**
 * Generate a signed URL for TheoremReach with user identity signature.
 * Uses the authenticated userId from context (never accepts from client).
 * Signature format: base64(HMAC-SHA1(secret, urlBeforeHash)), URL-safe encoding
 */
export async function getTheoremReachSignedUrlImpl(userId: string): Promise<string> {
  // Read the app_id (API key) from the theoremreach provider row
  const { data: provider, error: providerError } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("app_id")
    .eq("slug", "theoremreach")
    .maybeSingle();

  if (providerError) {
    console.error("[theoremreach] Database error:", providerError);
    throw providerError;
  }
  if (!provider?.app_id) {
    throw new Error("TheoremReach provider not configured (missing app_id)");
  }

  const apiKey = provider.app_id.trim();

  // Read the secret from environment (server-only)
  const secret = process.env["THEOREMREACH_SECRET_KEY"]?.trim();
  if (!secret) {
    throw new Error("Environment variable THEOREMREACH_SECRET_KEY is not configured");
  }

  // Build the base URL with parameters (before hash)
  const baseUrl = `https://theoremreach.com/respondent_entry/direct?api_key=${encodeURIComponent(apiKey)}&user_id=${encodeURIComponent(userId)}`;

  // Generate HMAC-SHA1 signature
  const crypto = await import("crypto");
  const hmac = crypto.createHmac("sha1", secret).update(baseUrl, "utf8").digest("base64");
  
  // Make it URL-safe (replace + with -, / with _, remove =)
  const urlSafeHash = hmac.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");

  // Append the hash to complete the signed URL
  const signedUrl = `${baseUrl}&hash=${urlSafeHash}`;

  console.log("[theoremreach] Generated signed URL successfully");
  return signedUrl;
}

/**
 * Signed hosted-wall URL for RapidoReach.
 * UID = `${userId}-${appId}-${md5(`${userId}-${appId}-${appKey}`)}` (lowercase hex), URL-encoded.
 * The App Key never leaves the server; userId always comes from the authenticated session
 * (or a server-issued quest token), never from the client.
 */
export async function getRapidoReachWallUrlImpl(userId: string): Promise<string> {
  const { data: provider, error } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("app_id")
    .eq("slug", "rapidoreach")
    .maybeSingle();
  if (error) throw error;
  const appId = provider?.app_id?.trim();
  if (!appId) throw new Error("RapidoReach provider not configured (missing app_id)");
  const appKey = process.env["RAPIDOREACH_APP_KEY"]?.trim();
  if (!appKey) throw new Error("Environment variable RAPIDOREACH_APP_KEY is not configured");

  const { createHash } = await import("crypto");
  const payload = `${userId}-${appId}`;
  const checksum = createHash("md5").update(`${payload}-${appKey}`).digest("hex");
  return `https://www.rapidoreach.com/ofw/?userId=${encodeURIComponent(`${payload}-${checksum}`)}`;
}

/**
 * Generate a per-player wall URL for Torox by calling their session endpoint.
 * Uses the authenticated userId from context (never accepts from client).
 * Wall URL is a random per-player token and must be generated on every click.
 */
export async function getToroxWallUrlImpl(userId: string): Promise<string> {
  // Read the app_id (placement_id) from the torox provider row
  const { data: provider, error: providerError } = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("app_id, enabled")
    .eq("slug", "torox")
    .maybeSingle();

  if (providerError) {
    throw providerError;
  }
  if (!provider) {
    throw new Error("Torox provider not configured");
  }
  if (!provider.enabled) {
    throw new Error("Torox provider is not enabled");
  }
  if (!provider.app_id) {
    throw new Error("Torox provider missing placement ID (app_id)");
  }

  const placementId = provider.app_id.trim();

  // Read the token from environment (server-only)
  const token = process.env["TOROX_WALL_TOKEN"]?.trim();
  if (!token) {
    throw new Error("Environment variable TOROX_WALL_TOKEN is not configured");
  }

  // Read API base (default to production)
  const apiBase = (process.env["TOROX_API_BASE"] || "https://api.wall.torox.io").trim();

  // Build the session endpoint URL
  const sessionUrl = new URL(`${apiBase}/partner/session`);
  sessionUrl.searchParams.set("placement_id", placementId);
  sessionUrl.searchParams.set("token", token);

  // Call the Torox session endpoint
  let response: Response;
  try {
    response = await fetch(sessionUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        player: {
          uid: userId,
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    throw new Error(
      `Failed to connect to Torox: ${err instanceof Error ? err.message : "network error"}`,
    );
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Torox session API error (${response.status}): ${text.slice(0, 200)}`);
  }

  // Parse response
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("Torox session API returned invalid JSON");
  }

  // Validate response structure
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Torox session API returned invalid response");
  }

  const result = parsed as Record<string, unknown>;

  // Check ok field
  if (result.ok !== true) {
    throw new Error("Torox session API returned ok=false");
  }

  // Extract wall_url
  const wallUrl = String(result.wall_url ?? "").trim();
  if (!wallUrl) {
    throw new Error("Torox session API did not return wall_url");
  }

  // Validate it's an HTTPS URL on a torox.io host
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(wallUrl);
  } catch {
    throw new Error("Torox session API returned invalid wall_url");
  }

  if (parsedUrl.protocol !== "https:") {
    throw new Error("Torox wall_url must use HTTPS");
  }

  if (!parsedUrl.hostname.endsWith(".torox.io") && parsedUrl.hostname !== "torox.io") {
    throw new Error("Torox wall_url must be on a torox.io domain");
  }

  return wallUrl;
}
