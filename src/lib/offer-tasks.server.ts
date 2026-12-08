/**
 * Network Offer Tasks - Server-side functions
 * 
 * Server functions for processing offer task completions from postback handlers.
 * Admin CRUD and user functions are in offer-tasks.functions.ts (callable from routes).
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";

type OfferTask = Database["public"]["Tables"]["offer_tasks"]["Row"];
type OfferTaskCompletion = Database["public"]["Tables"]["offer_task_completions"]["Row"];

/**
 * Get active offer task for an offer (used by postback handlers)
 * @returns Active offer task or null
 */
export async function getActiveOfferTask(offerId: string): Promise<OfferTask | null> {
  const { data, error } = await supabaseAdmin
    .from("offer_tasks")
    .select("*")
    .eq("offer_id", offerId)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    console.error("[offer-tasks] Error fetching active task:", error);
    return null;
  }

  return data;
}

/**
 * Process offer task completion (called from postback handlers)
 * Creates completion log with network payout for admin margin analysis
 * 
 * @param params Completion parameters
 * @returns Success status
 */
export async function processOfferTaskCompletion(params: {
  offerTaskId: string;
  offerId: string;
  userId: string;
  offerClaimId: string;
  networkPayoutUsd: number;
  rewardAmount: number;
  providerSlug: string;
  externalLeadId: string;
}): Promise<{ success: boolean; error?: string }> {
  const {
    offerTaskId,
    offerId,
    userId,
    offerClaimId,
    networkPayoutUsd,
    rewardAmount,
    providerSlug,
    externalLeadId,
  } = params;

  // Insert completion log (unique constraint on user+offer prevents duplicates)
  const { error } = await supabaseAdmin
    .from("offer_task_completions")
    .insert({
      offer_task_id: offerTaskId,
      offer_id: offerId,
      user_id: userId,
      offer_claim_id: offerClaimId,
      network_payout_usd: networkPayoutUsd,
      reward_amount: rewardAmount,
      provider_slug: providerSlug,
      external_lead_id: externalLeadId,
    } as never);

  if (error) {
    // Unique constraint violation = user already completed this task
    if (error.code === "23505") {
      return { success: false, error: "already_completed" };
    }

    console.error("[offer-tasks] Error logging completion:", error);
    return { success: false, error: error.message };
  }

  return { success: true };
}

/**
 * Check if user has already completed an offer task
 * Used to prevent duplicate completions
 */
export async function hasUserCompletedOfferTask(
  userId: string,
  offerId: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("offer_task_completions")
    .select("id")
    .eq("user_id", userId)
    .eq("offer_id", offerId)
    .maybeSingle();

  if (error) {
    console.error("[offer-tasks] Error checking completion:", error);
    return false;
  }

  return data !== null;
}

/**
 * Get all offer task completions for admin analytics
 * Includes network payout for margin analysis
 */
export async function getOfferTaskCompletionsForAdmin(filters?: {
  offerTaskId?: string;
  userId?: string;
  limit?: number;
}): Promise<{
  data: (OfferTaskCompletion & {
    offer_tasks: { title_override: string | null };
    offers: { title: string; external_offer_id: string };
    profiles: { username: string | null; email: string | null };
  })[];
  error: string | null;
}> {
  let query = supabaseAdmin
    .from("offer_task_completions")
    .select(
      `
      *,
      offer_tasks (title_override),
      offers (title, external_offer_id),
      profiles (username, email)
    `,
    )
    .order("created_at", { ascending: false });

  if (filters?.offerTaskId) {
    query = query.eq("offer_task_id", filters.offerTaskId);
  }

  if (filters?.userId) {
    query = query.eq("user_id", filters.userId);
  }

  if (filters?.limit) {
    query = query.limit(filters.limit);
  }

  const { data, error } = await query;

  if (error) {
    console.error("[offer-tasks] Error fetching completions:", error);
    return { data: [], error: error.message };
  }

  return { data: data as any, error: null };
}
