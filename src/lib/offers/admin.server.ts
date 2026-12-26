import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Admin-only offer management + dashboard aggregates. Reads/writes only existing columns. */

export type ManualOfferInput = {
  id?: string | undefined;
  title: string;
  description: string;
  requirements: string;
  notAllowed: string;
  icon: string;
  rewardAmount: number;
  networkPayout?: number | null | undefined;
  clickUrl?: string | null | undefined;
  countries: string[];
  devices: string[];
  expiresAt?: string | null | undefined;
  isActive: boolean;
  isFeatured: boolean;
  sortOrder: number;
  adminPriority: number;
  // Limited-deal
  isLimitedDeal?: boolean | undefined;
  dealGroupId?: string | null | undefined;
  actualCost?: number | null | undefined;
  payoutPercentage?: number | undefined;
  maxPayoutCap?: number | null | undefined;
  /**
   * Decorative badge fields. Rendered verbatim on the offer card and NOT used in
   * any reward calculation — reward_amount is unaffected by these.
   */
  displayPrice?: string | null | undefined;
  displayPercent?: number | null | undefined;
  // Payout mode
  payoutMode?: "manual" | "manual_proof" | "auto_postback" | undefined;
  postbackSecretRef?: string | null | undefined;
  postbackIpAllowlist?: string[] | undefined;
  category?:
    | "App Install"
    | "Trial"
    | "Deals"
    | "Survey"
    | "Games"
    | "Link Locker"
    | "Shortlink"
    | null
    | undefined;
  tags?: ("Hot" | "Trending" | "Easy" | "Popular")[] | undefined;
};

export async function adminDashboardImpl() {
  const [
    profiles,
    pendingWithdrawals,
    approvedClaims,
    referrals,
    networkClaims,
    providers,
    offerCounts,
  ] = await Promise.all([
    supabaseAdmin
      .from("profiles")
      .select(
        "id, wallet_balance, held_balance, lifetime_earned, lifetime_withdrawn, is_flagged, updated_at, created_at",
      )
      .limit(5000),
    supabaseAdmin.from("withdrawal_requests").select("amount, status").limit(5000),
    supabaseAdmin.from("offer_claims").select("status, reward_amount, offer_id").limit(5000),
    supabaseAdmin.from("referrals").select("status, bonus_amount").limit(5000),
    supabaseAdmin
      .from("offer_claims")
      .select("reward_amount, status, offers:offer_id(source, network_payout)")
      .eq("status", "approved")
      .limit(5000),
    supabaseAdmin.from("offer_providers").select("id, name, enabled, last_synced_at, sync_status"),
    supabaseAdmin.from("offers").select("id, source, is_active").limit(20000),
  ]);

  const users = profiles.data ?? [];
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const claims = approvedClaims.data ?? [];
  const withdrawals = pendingWithdrawals.data ?? [];
  const refs = referrals.data ?? [];
  const offers = offerCounts.data ?? [];

  let networkRevenue = 0;
  for (const claim of networkClaims.data ?? []) {
    const offer = claim.offers as unknown as {
      source: string;
      network_payout: number | null;
    } | null;
    if (offer?.source === "network" && offer.network_payout != null) {
      networkRevenue += Number(offer.network_payout) - Number(claim.reward_amount);
    }
  }

  return {
    users: {
      total: users.length,
      active: users.filter((u) => new Date(u.updated_at).getTime() >= cutoff).length,
      flagged: users.filter((u) => u.is_flagged).length,
    },
    money: {
      lifetimeEarned: users.reduce((s, u) => s + Number(u.lifetime_earned), 0),
      lifetimeWithdrawn: users.reduce((s, u) => s + Number(u.lifetime_withdrawn), 0),
      walletLiability: users.reduce((s, u) => s + Number(u.wallet_balance), 0),
      heldLiability: users.reduce((s, u) => s + Number(u.held_balance), 0),
      pendingWithdrawalCount: withdrawals.filter((w) => w.status === "pending").length,
      pendingWithdrawalAmount: withdrawals
        .filter((w) => w.status === "pending")
        .reduce((s, w) => s + Number(w.amount), 0),
      networkRevenue,
    },
    offers: {
      total: offers.length,
      manual: offers.filter((o) => o.source === "manual").length,
      network: offers.filter((o) => o.source === "network").length,
      active: offers.filter((o) => o.is_active).length,
      completions: claims.filter((c) => c.status === "approved").length,
      pendingClaims: claims.filter((c) => c.status === "pending").length,
    },
    referrals: {
      total: refs.length,
      credited: refs.filter((r) => r.status !== "pending").length,
      paid: refs.reduce((s, r) => s + Number(r.bonus_amount), 0),
    },
    providers: (providers.data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      syncStatus: p.sync_status,
      lastSyncedAt: p.last_synced_at,
    })),
  };
}

export async function listAdminOffersImpl(input: {
  source: "all" | "manual" | "network";
  search?: string | undefined;
  status?: "all" | "active" | "inactive" | "featured" | "expired" | undefined;
  providerId?: string | undefined;
  country?: string | undefined;
  category?: string | undefined;
  device?: string | undefined;
  limit: number;
}) {
  let q = supabaseAdmin
    .from("offers")
    .select(
      "id, title, description, requirements, not_allowed, icon, source, provider_id, external_offer_id, reward_amount, network_payout, revenue_share, click_url, countries, devices, expires_at, last_seen_at, is_active, is_featured, sort_order, admin_priority, created_at, updated_at, is_limited_deal, deal_group_id, actual_cost, payout_percentage, max_payout_cap, display_price, display_percent, payout_mode, postback_secret_ref, postback_ip_allowlist, category, category_manual, tags, tags_manual, is_casino, casino_manual, is_multi_step, offer_providers:provider_id(name, slug)",
    )
    .order("admin_priority", { ascending: false })
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: false })
    .limit(input.limit);

  if (input.source !== "all") q = q.eq("source", input.source);
  if (input.providerId) q = q.eq("provider_id", input.providerId);
  if (input.search) q = q.ilike("title", `%${input.search}%`);
  if (input.country) q = q.contains("countries", [input.country.toUpperCase()]);
  if (input.category) q = q.eq("category", input.category);
  if (input.device) q = q.contains("devices", [input.device]);
  if (input.status === "active") q = q.eq("is_active", true);
  if (input.status === "inactive") q = q.eq("is_active", false);
  if (input.status === "featured") q = q.eq("is_featured", true);
  if (input.status === "expired") q = q.lt("expires_at", new Date().toISOString());

  const { data, error } = await q;
  if (error) throw error;
  return data;
}

export async function upsertManualOfferImpl(input: ManualOfferInput) {
  // Import normalizeDevices for device normalization
  const { normalizeDevices } = await import("./normalize-devices");
  
  // Guard: offers without click URL must use manual_proof payout mode
  const hasClickUrl = Boolean(input.clickUrl?.trim());
  if (!hasClickUrl && input.payoutMode !== "manual_proof") {
    throw new Error("Offers without a Click URL must use Manual + proof payout mode.");
  }

  // Guard: auto_postback requires a URL
  if (input.payoutMode === "auto_postback" && !hasClickUrl) {
    throw new Error("Auto-tracked offers must have a Click URL.");
  }

  // Server-side reward enforcement for limited-deal offers — never trust the
  // client's rewardAmount, always recompute from actual_cost / % / cap.
  //
  // Everything else stores the amount as entered. The display_* fields below are
  // decorative and deliberately play no part in this.
  let effectiveReward = input.rewardAmount;
  if (input.isLimitedDeal) {
    const { computeLimitedDealReward } = await import("./proof.server");
    effectiveReward = computeLimitedDealReward({
      actual_cost: input.actualCost ?? null,
      payout_percentage: input.payoutPercentage ?? 110,
      max_payout_cap: input.maxPayoutCap ?? null,
    });
  }

  const row = {
    title: input.title,
    description: input.description,
    requirements: input.requirements,
    not_allowed: input.notAllowed ?? "",
    icon: input.icon || "gift",
    reward_amount: effectiveReward,
    network_payout: input.networkPayout ?? null,
    click_url: input.clickUrl ?? null,
    countries: input.countries.map((c) => c.toUpperCase()),
    devices: normalizeDevices(input.devices), // Normalize devices (e.g., "All" → [])
    expires_at: input.expiresAt ?? null,
    is_active: input.isActive,
    is_featured: input.isFeatured,
    sort_order: input.sortOrder,
    admin_priority: input.adminPriority,
    source: "manual",
    // Limited-deal
    is_limited_deal: Boolean(input.isLimitedDeal),
    deal_group_id: input.dealGroupId?.trim() || null,
    actual_cost: input.actualCost ?? null,
    payout_percentage: input.payoutPercentage ?? 110,
    max_payout_cap: input.maxPayoutCap ?? null,
    // Display-only badges. Empty string is normalised to NULL so "unset" is a
    // single representation everywhere.
    display_price: input.displayPrice?.trim() || null,
    display_percent: input.displayPercent ?? null,
    // Payout mode
    payout_mode: input.payoutMode ?? "manual",
    postback_secret_ref: input.postbackSecretRef?.trim() || null,
    postback_ip_allowlist: input.postbackIpAllowlist ?? [],
    // Category + tags (admin-driven, so flag as manual to freeze against syncs).
    category: input.category ?? null,
    category_manual: input.category !== undefined,
    tags: input.tags ?? [],
    tags_manual: input.tags !== undefined,
  };

  if (input.id) {
    const existing = await supabaseAdmin
      .from("offers")
      .select("source")
      .eq("id", input.id)
      .single();
    if (existing.error) throw new Error("Offer not found.");
    if (existing.data.source !== "manual") {
      throw new Error("Only manual offers can be edited here.");
    }
    const { data, error } = await supabaseAdmin
      .from("offers")
      .update(row)
      .eq("id", input.id)
      .select("id")
      .single();
    if (error) throw error;

    // Clear assembled cache so changes show immediately
    const { clearAssembledCache } = await import("./feed-cache.server");
    await clearAssembledCache();

    return data;
  }

  const { data, error } = await supabaseAdmin
    .from("offers")
    .insert({ ...row, provider_id: null, external_offer_id: null })
    .select("id")
    .single();
  if (error) throw error;

  // Clear assembled cache so new offer shows immediately
  const { clearAssembledCache } = await import("./feed-cache.server");
  await clearAssembledCache();

  return data;
}

export async function deleteManualOfferImpl(id: string) {
  const existing = await supabaseAdmin.from("offers").select("source").eq("id", id).single();
  if (existing.error) throw new Error("Offer not found.");
  if (existing.data.source !== "manual") {
    throw new Error("Network offers can't be deleted — deactivate them instead.");
  }
  const claims = await supabaseAdmin.from("offer_claims").select("id").eq("offer_id", id).limit(1);
  if (claims.data?.length) {
    // Preserve claim history: deactivate instead of hard delete.
    const { error } = await supabaseAdmin.from("offers").update({ is_active: false }).eq("id", id);
    if (error) throw error;

    // Clear assembled cache
    const { clearAssembledCache } = await import("./feed-cache.server");
    await clearAssembledCache();

    return { deleted: false, deactivated: true };
  }
  const { error } = await supabaseAdmin.from("offers").delete().eq("id", id);
  if (error) throw error;

  // Clear assembled cache
  const { clearAssembledCache } = await import("./feed-cache.server");
  await clearAssembledCache();

  return { deleted: true, deactivated: false };
}

export async function updateOfferControlsImpl(input: {
  id: string;
  isActive?: boolean | undefined;
  isFeatured?: boolean | undefined;
  adminPriority?: number | undefined;
  sortOrder?: number | undefined;
  rewardAmount?: number | undefined;
  revenueShare?: number | undefined;
  payoutMode?: "manual" | "manual_proof" | "auto_postback" | undefined;
  postbackSecretRef?: string | null | undefined;
  pushToBottom?: boolean | null | undefined;
  category?:
    | "App Install"
    | "Trial"
    | "Deals"
    | "Survey"
    | "Games"
    | "Link Locker"
    | "Shortlink"
    | null
    | undefined;
  tags?: ("Hot" | "Trending" | "Easy" | "Popular")[] | undefined;
  /** true/false = admin decision (locks it against sync); null = back to automatic classification. */
  isCasino?: boolean | null | undefined;
}) {
  const patch: {
    is_active?: boolean;
    is_featured?: boolean;
    admin_priority?: number;
    sort_order?: number;
    reward_amount?: number;
    revenue_share?: number;
    payout_mode?: string;
    postback_secret_ref?: string | null;
    push_to_bottom?: boolean | null;
    category?: string | null;
    category_manual?: boolean;
    tags?: string[];
    tags_manual?: boolean;
    is_casino?: boolean;
    casino_manual?: boolean;
  } = {};
  if (input.isActive !== undefined) patch.is_active = input.isActive;
  if (input.isFeatured !== undefined) patch.is_featured = input.isFeatured;
  if (input.adminPriority !== undefined) patch.admin_priority = input.adminPriority;
  if (input.sortOrder !== undefined) patch.sort_order = input.sortOrder;
  if (input.rewardAmount !== undefined) patch.reward_amount = input.rewardAmount;
  if (input.revenueShare !== undefined) patch.revenue_share = input.revenueShare;
  if (input.payoutMode !== undefined) patch.payout_mode = input.payoutMode;
  if (input.postbackSecretRef !== undefined)
    patch.postback_secret_ref = input.postbackSecretRef?.trim() || null;
  if (input.pushToBottom !== undefined) patch.push_to_bottom = input.pushToBottom;
  // Category + tags: an admin write flips the *_manual flag, which the sync
  // engine (`syncProviderImpl`) then honours by stripping those columns from
  // its upsert payload. Admin can still change them again later — only the
  // sync path is restricted.
  if (input.category !== undefined) {
    patch.category = input.category;
    patch.category_manual = true;
  }
  if (input.tags !== undefined) {
    patch.tags = input.tags;
    patch.tags_manual = true;
  }
  // Casino flag: same pattern as category_manual. true/false locks the value against sync;
  // null releases the lock (the next sync re-classifies by keywords).
  if (input.isCasino !== undefined) {
    if (input.isCasino === null) {
      patch.casino_manual = false;
    } else {
      patch.is_casino = input.isCasino;
      patch.casino_manual = true;
    }
  }
  if (!Object.keys(patch).length) return { ok: true };
  const { error } = await supabaseAdmin.from("offers").update(patch).eq("id", input.id);
  if (error) throw error;

  // Clear assembled cache so changes show immediately
  const { clearAssembledCache } = await import("./feed-cache.server");
  await clearAssembledCache();

  return { ok: true };
}
