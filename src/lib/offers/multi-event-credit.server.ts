/**
 * Multi-event network offers (Torox, GemiAd) send one postback PER EVENT ("Reach Rank 2",
 * "Reach Rank 3", ...). offer_claims allows only one row per (user_id, offer_id), so the first
 * event creates + settles the claim and every later event used to fail the insert and was
 * silently answered as "duplicate" — the user was never paid for it.
 *
 * This credits such a later event straight to the wallet, still exactly once:
 *   - wallet_apply with a deterministic reference id per (provider, dedupKey), and the unique
 *     index wallet_transactions_credit_once (user, source='offer', kind='earned', reference_id)
 *     makes a repeated postback a no-op;
 *   - only when the existing claim for this user+offer is APPROVED (the first event was accepted);
 *   - over-cap amounts are NOT auto-credited (logged for manual review), same rule as the claim path.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logAutomation } from "@/lib/automation/logs.server";
import { deterministicReferenceId, walletApply } from "@/lib/wallet/rpc.server";

export type ClaimInsertError = { code?: string; message?: string } | null | undefined;

/** True when the insert failed only because the user already has a claim for this offer. */
export function isUserOfferConflict(error: ClaimInsertError): boolean {
  if (!error) return false;
  const msg = error.message ?? "";
  return (
    error.code === "23505" &&
    (msg.includes("offer_claims_user_id_offer_id_key") || msg.includes("offer_claims_user_offer_active_uniq"))
  );
}

export type ExtraEventResult =
  | { handled: true; ok: true; status: "credited" | "duplicate"; reward?: number; claimId?: string }
  | { handled: true; ok: false; status: "rejected"; reason: string }
  | { handled: false };

export async function creditAdditionalOfferEvent(input: {
  provider: "torox" | "gemiad";
  logSource: string;
  userId: string;
  offerId: string;
  offerTitle: string;
  dedupKey: string;
  reward: number;
  requiresManualReview: boolean;
  context: Record<string, unknown>;
}): Promise<ExtraEventResult> {
  const { data: existing } = await supabaseAdmin
    .from("offer_claims")
    .select("id, status")
    .eq("user_id", input.userId)
    .eq("offer_id", input.offerId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!existing) return { handled: false };
  const claimId = (existing as { id: string }).id;
  const claimStatus = (existing as { status: string }).status;

  if (claimStatus !== "approved") {
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: input.logSource,
      userId: input.userId,
      referenceId: claimId,
      message: `Multi-event postback for ${input.provider} offer with a ${claimStatus} claim: not credited, needs review`,
      context: { ...input.context, dedupKey: input.dedupKey, claimStatus, creditedAmount: input.reward },
    });
    return { handled: true, ok: false, status: "rejected", reason: `claim_${claimStatus}` };
  }

  if (input.requiresManualReview) {
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: input.logSource,
      userId: input.userId,
      referenceId: claimId,
      message: `Multi-event ${input.provider} event $${input.reward.toFixed(2)} exceeds auto-credit cap, pending manual review`,
      context: { ...input.context, dedupKey: input.dedupKey, creditedAmount: input.reward },
    });
    return { handled: true, ok: true, status: "credited", reward: input.reward, claimId };
  }

  try {
    const result = await walletApply({
      userId: input.userId,
      amount: input.reward,
      source: "offer",
      kind: "earned",
      description: `Offer reward: ${input.offerTitle} (additional event)`.slice(0, 200),
      referenceId: deterministicReferenceId(input.provider, "event", input.dedupKey),
    });
    await logAutomation({
      eventType: "wallet_credit",
      status: result.duplicate ? "warning" : "success",
      source: input.logSource,
      userId: input.userId,
      referenceId: claimId,
      message: result.duplicate
        ? `Duplicate multi-event ${input.provider} postback ignored`
        : `Credited $${input.reward.toFixed(2)} for additional event of ${input.offerTitle}`,
      context: { ...input.context, dedupKey: input.dedupKey, creditedAmount: input.reward, walletTransactionId: result.transactionId },
    });
    return { handled: true, ok: true, status: result.duplicate ? "duplicate" : "credited", reward: input.reward, claimId };
  } catch (error) {
    await logAutomation({
      eventType: "wallet_credit",
      status: "error",
      source: input.logSource,
      userId: input.userId,
      referenceId: claimId,
      message: error instanceof Error ? error.message : "Wallet credit failed (additional event)",
      context: { ...input.context, dedupKey: input.dedupKey, creditedAmount: input.reward },
    });
    return { handled: true, ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }
}
