/**
 * GemiAd Offer Feed postback processor.
 * 
 * Security:
 * - SHA256 hash verification: hash = sha256(userId + offerId + txid + secret)
 * - IP allowlist: 64.226.92.208 (GemiAd postback source)
 * - Must respond HTTP 200 "Approved" within 5 seconds
 * - Idempotent: GemiAd retries up to 3 times on failure
 * 
 * Postback parameters:
 * - userId: User UUID
 * - offerId: GemiAd external offer ID
 * - offerName: Offer name (logged only)
 * - eventId: Event ID (for multi-step offers)
 * - eventName: Event name (logged only)
 * - payout: Network payout in USD (positive for credit, negative for reversal)
 * - reward: User reward amount (logged only, NOT used for crediting)
 * - txid: Unique transaction ID (deduplication key)
 * - status: "completed" | "rejected"
 * - ip: User's IP address (logged only)
 * - sub1, sub2: Optional tracking params (logged only)
 * - hash: SHA256 signature
 * 
 * Reversal handling:
 * - status="rejected" OR payout < 0: Do not credit, wallet untouched
 * - Log the reversal for audit purposes
 */

import { createHash, timingSafeEqual } from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { payReferralMilestone } from "@/lib/coinquest.server";
import { settleOfferClaimRpc } from "@/lib/wallet/rpc.server";
import { logAutomation } from "@/lib/automation/logs.server";
import { creditAdditionalOfferEvent, isUserOfferConflict } from "./multi-event-credit.server";

export type GemiAdPostbackResult = {
  ok: boolean;
  status: "credited" | "duplicate" | "rejected";
  reason?: string;
  reward?: number;
  claimId?: string;
};

export type GemiAdPostbackParams = {
  userId: string;
  offerId: string;
  offerName?: string;
  eventId?: string;
  eventName?: string;
  payout: string;
  reward?: string;
  txid: string;
  status: string;
  ip?: string;
  sub1?: string;
  sub2?: string;
  hash: string;
};

const GEMIAD_SOURCE_IP = "64.226.92.208";

/**
 * Validate UUID format (RFC 4122).
 */
function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/**
 * SHA256 hash helper (lowercase hex).
 */
function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex").toLowerCase();
}

/**
 * Constant-time hash comparison.
 */
function secureEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Process GemiAd feed postback.
 * 
 * Flow:
 * 1. Verify source IP is 64.226.92.208
 * 2. Verify SHA256 hash = sha256(userId + offerId + txid + secret)
 * 3. Validate required parameters and UUID format
 * 4. Check status and payout for reversal
 * 5. Find offer by provider=gemiad and external_offer_id
 * 6. Validate user UUID exists
 * 7. Dedupe on (provider_slug='gemiad', external_lead_id=txid)
 * 8. Credit wallet using existing offer claim settlement logic
 */
export async function processGemiAdPostback(
  params: GemiAdPostbackParams,
  sourceIp: string | null,
): Promise<GemiAdPostbackResult> {
  const {
    userId,
    offerId: externalOfferId,
    offerName,
    eventId,
    eventName,
    payout: payoutStr,
    reward: rewardStr,
    txid,
    status,
    ip: userIp,
    sub1,
    sub2,
    hash: providedHash,
  } = params;

  // 1. Verify source IP
  if (sourceIp !== GEMIAD_SOURCE_IP) {
    await logError("invalid_source_ip", null, userId, null, txid, sourceIp, {
      expectedIp: GEMIAD_SOURCE_IP,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_source_ip" };
  }

  // 2. Verify hash
  const secret = process.env["GEMIAD_FEED_SECRET_KEY"];
  if (!secret) {
    await logError("secret_not_configured", null, userId, null, txid, sourceIp, { userIp });
    return { ok: false, status: "rejected", reason: "secret_not_configured" };
  }

  // Hash = sha256(userId + offerId + txid + secret)
  const signatureString = `${userId}${externalOfferId}${txid}${secret}`;
  const expectedHash = sha256Hex(signatureString);

  if (!secureEquals(expectedHash, providedHash)) {
    await logError("invalid_signature", null, userId, externalOfferId, txid, sourceIp, {
      providedHash,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_signature" };
  }

  // 3. Validate required parameters
  if (!userId || !externalOfferId || !txid || !payoutStr) {
    await logError("missing_parameters", null, userId, externalOfferId, txid, sourceIp, {
      hasUserId: Boolean(userId),
      hasOfferId: Boolean(externalOfferId),
      hasTxid: Boolean(txid),
      hasPayout: Boolean(payoutStr),
      userIp,
    });
    return { ok: false, status: "rejected", reason: "missing_parameters" };
  }

  // 4. Validate UUID format before DB query
  if (!isValidUuid(userId)) {
    await logError("invalid_user_uuid", null, userId, externalOfferId, txid, sourceIp, { userIp });
    return { ok: false, status: "rejected", reason: "invalid_user_uuid" };
  }

  // 5. Validate payout is a finite number
  const payoutAmount = Number.parseFloat(payoutStr);
  if (!Number.isFinite(payoutAmount)) {
    await logError("invalid_payout", null, userId, externalOfferId, txid, sourceIp, {
      payout: payoutStr,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_payout" };
  }

  // 6. Check for reversal: status="rejected" OR payout < 0
  const isReversal = status === "rejected" || payoutAmount < 0;

  if (isReversal) {
    // Check if there's an offer task completion to reverse
    const { data: offer } = await supabaseAdmin
      .from("offers")
      .select("id, external_offer_id, offer_providers!inner(slug)")
      .eq("external_offer_id", externalOfferId)
      .eq("offer_providers.slug", "gemiad")
      .maybeSingle();

    if (offer) {
      const { getActiveOfferTask, reverseOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
      const offerTask = await getActiveOfferTask(offer.id);
      
      if (offerTask && userId) {
        await reverseOfferTaskCompletion(offerTask.id, userId, offer.id);
        await logAutomation({
          eventType: "sdk_postback",
          status: "warning",
          source: "gemiad_feed_postback",
          userId,
          message: "GemiAd offer task reversed",
          context: {
            offerTaskId: offerTask.id,
            externalOfferId,
            offerName,
            txid,
            status,
            payout: payoutAmount,
            userIp,
            sourceIp,
          },
        });
      }
    }

    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "gemiad_feed_postback",
      userId,
      message: "GemiAd reversal received (not credited)",
      context: {
        externalOfferId,
        offerName,
        eventId,
        eventName,
        txid,
        payout: payoutAmount,
        status,
        userIp,
        sourceIp,
        sub1,
        sub2,
      },
    });
    // Return success (reversal acknowledged) but do NOT credit
    return { ok: true, status: "rejected", reason: "reversal" };
  }

  // Validate payout > 0 for credit
  if (payoutAmount <= 0) {
    await logError("invalid_payout_amount", null, userId, externalOfferId, txid, sourceIp, {
      payout: payoutAmount,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_payout_amount" };
  }

  // 7. Find offer by external_offer_id and provider
  const offerQuery = await supabaseAdmin
    .from("offers")
    .select("id, title, reward_amount, network_payout, revenue_share, raw_payload, is_active, provider_id, offer_providers!inner(slug)")
    .eq("external_offer_id", externalOfferId)
    .eq("offer_providers.slug", "gemiad")
    .maybeSingle();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const offer = offerQuery.data as any;
  if (!offer) {
    await logError("offer_not_found", null, userId, externalOfferId, txid, sourceIp, {
      offerName,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "offer_not_found" };
  }

  if (!offer.is_active) {
    await logError("offer_inactive", offer.id, userId, externalOfferId, txid, sourceIp, {
      offerName,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "offer_inactive" };
  }

  // 7a. Check for active offer task (Network Offer Tasks feature)
  const { getActiveOfferTask, processOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
  const offerTask = await getActiveOfferTask(offer.id);

  // 8. Validate user exists
  const userQuery = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", userId)
    .maybeSingle();

  if (!userQuery.data) {
    await logError("user_not_found", offer.id, userId, externalOfferId, txid, sourceIp, {
      offerName,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "user_not_found" };
  }

  // 9. Determine if multi-event offer
  const rawOfferData = offer.raw_payload || {};
  const events = Array.isArray(rawOfferData.events) ? rawOfferData.events : [];
  const isMultiEvent = events.length > 1;
  
  // 9a. Calculate reward - offer task overrides normal reward calculation
  const networkPayout = Number(offer.network_payout) || 0;
  const postbackPayoutUsd = payoutAmount;
  const shouldUsePostbackPayout = isMultiEvent || (postbackPayoutUsd < networkPayout * 0.5);
  
  let reward: number;
  let creditReason: string;
  
  if (offerTask) {
    // Network Offer Task: Use fixed reward from task, skip normal calculation
    reward = Number(offerTask.reward_amount);
    creditReason = `offer_task (fixed reward: $${reward})`;
    
    await logAutomation({
      eventType: "sdk_postback",
      status: "info",
      source: "gemiad_feed_postback",
      userId,
      message: "GemiAd offer task completion - using fixed reward",
      context: {
        offerId: offer.id,
        offerTaskId: offerTask.id,
        externalOfferId,
        txid,
        eventId: eventId || null,
        eventName: eventName || null,
        postbackPayout: postbackPayoutUsd,
        networkPayout,
        normalReward: offer.reward_amount,
        taskReward: reward,
        reason: creditReason,
      },
    });
  } else if (shouldUsePostbackPayout) {
    // Guard path: Use postback payout with user revenue share
    const revenueShare = Number(offer.revenue_share) || (networkPayout > 0 ? offer.reward_amount / networkPayout : 0.8);
    const calculatedReward = Math.round(postbackPayoutUsd * revenueShare * 1000000) / 1000000; // 6 decimals
    const maxReward = Number(offer.reward_amount);
    reward = Math.min(calculatedReward, maxReward);
    
    creditReason = isMultiEvent 
      ? `event_payout (multi-event: ${events.length} events)` 
      : `event_payout (postback ${postbackPayoutUsd} < 50% of network ${networkPayout})`;
      
    await logAutomation({
      eventType: "sdk_postback",
      status: "info",
      source: "gemiad_feed_postback",
      userId,
      message: `Using postback payout for ${isMultiEvent ? 'multi-event' : 'low-payout'} offer`,
      context: {
        offerId: offer.id,
        externalOfferId,
        txid,
        eventId: eventId || null,
        eventName: eventName || null,
        postbackPayout: postbackPayoutUsd,
        networkPayout,
        revenueShare,
        calculatedReward,
        maxReward,
        creditedAmount: reward,
        reason: creditReason,
        isMultiEvent,
        eventCount: events.length,
      },
    });
  } else {
    // Normal path: single-event offer with consistent postback - use database reward_amount
    reward = Number(offer.reward_amount);
    creditReason = "offer_reward_amount";
  }
  
  // 9b. Apply caps
  const AUTO_CREDIT_CAP = Number(process.env["AUTO_CREDIT_CAP"]) || 50.0;
  const AUTO_CREDIT_HARD_LIMIT = Number(process.env["AUTO_CREDIT_HARD_LIMIT"]) || 2000.0;
  
  // Hard limit applies to all paths
  const exceedsHardLimit = reward > AUTO_CREDIT_HARD_LIMIT;
  
  // Soft cap only applies to guard path (multi-event or low payout)
  const exceedsSoftCap = shouldUsePostbackPayout && reward > AUTO_CREDIT_CAP;
  
  const requiresManualReview = exceedsHardLimit || exceedsSoftCap;

  // 10. Check for duplicate - include event in dedup key for multi-event offers
  const dedupKey = isMultiEvent && eventId 
    ? `${txid}:${eventId}` 
    : txid;
    
  const existingClaim = await supabaseAdmin
    .from("offer_claims")
    .select("id, status")
    .eq("provider_slug", "gemiad")
    .eq("external_lead_id", dedupKey)
    .maybeSingle();

  if (existingClaim.data) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "gemiad_feed_postback",
      userId,
      referenceId: existingClaim.data.id,
      message: "Duplicate GemiAd postback ignored",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        eventId: eventId || null,
        eventName: eventName || null,
        txid,
        dedupKey,
        userIp,
        sourceIp,
      },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", claimId: existingClaim.data.id };
  }

  // 11. Insert pending claim with dedup fields
  const adminNote = requiresManualReview 
    ? (exceedsHardLimit ? "auto credit hard limit" : "auto credit cap")
    : null;
    
  const claimInsert = await supabaseAdmin
    .from("offer_claims")
    .insert({
      user_id: userId,
      offer_id: offer.id,
      reward_amount: reward,
      status: "pending",
      provider_slug: "gemiad",
      external_lead_id: dedupKey,
      admin_note: adminNote,
    } as never)
    .select("id")
    .maybeSingle();

  if (claimInsert.error || !claimInsert.data) {
    // Later event of a multi-event offer: the user already has the (approved) claim for this
    // offer, so the insert hits UNIQUE (user_id, offer_id). Credit the event once to the wallet
    // instead of silently answering "duplicate" (that dropped every event after the first).
    if (isMultiEvent && isUserOfferConflict(claimInsert.error)) {
      const extra = await creditAdditionalOfferEvent({
        provider: "gemiad",
        logSource: "gemiad_feed_postback",
        userId,
        offerId: offer.id,
        offerTitle: offer.title,
        dedupKey,
        reward,
        requiresManualReview,
        context: { externalOfferId, txid, eventId: eventId || null, sourceIp },
      });
      if (extra.handled) {
        return extra.ok
          ? { ok: true, status: extra.status, reward: extra.reward, claimId: extra.claimId }
          : { ok: false, status: "rejected", reason: extra.reason };
      }
    }
    if (claimInsert.error && !isUserOfferConflict(claimInsert.error) && claimInsert.error.code !== "23505") {
      // Not a uniqueness collision: a real DB error. Log it and let the network retry.
      await logAutomation({
        eventType: "sdk_postback",
        status: "error",
        source: "gemiad_feed_postback",
        userId,
        message: `gemiad claim insert failed: ${claimInsert.error.message}`,
        context: { dedupKey, externalOfferId },
      });
      return { ok: false, status: "rejected", reason: "claim_insert_failed" };
    }
    // Unique constraint collision = concurrent duplicate
    return { ok: true, status: "duplicate", reason: "duplicate" };
  }

  // 12. If amount exceeds cap, leave pending for manual review (do NOT credit wallet)
  if (requiresManualReview) {
    const capType = exceedsHardLimit ? "hard limit" : "soft cap";
    const capValue = exceedsHardLimit ? AUTO_CREDIT_HARD_LIMIT : AUTO_CREDIT_CAP;
    
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: "gemiad_feed_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: `Claim $${reward.toFixed(2)} exceeds ${capType} ($${capValue}), pending manual review`,
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        eventId: eventId || null,
        eventName: eventName || null,
        txid,
        dedupKey,
        postbackPayout: postbackPayoutUsd,
        creditedAmount: reward,
        autoCreditCap: AUTO_CREDIT_CAP,
        autoCreditHardLimit: AUTO_CREDIT_HARD_LIMIT,
        exceedsHardLimit,
        exceedsSoftCap,
        creditReason,
        userIp,
        sourceIp,
        sub1,
        sub2,
      },
    });
    return { ok: true, status: "credited", reward, claimId: claimInsert.data.id };
  }

  // 13. Settle claim and credit wallet atomically
  // 13. Settle claim and credit wallet atomically
  try {
    const settled = await settleOfferClaimRpc({
      claimId: claimInsert.data.id,
      decision: "approved",
      note: `Auto-credited via GemiAd feed postback (${creditReason})`,
      reward,
    });

    if (!settled.settled) {
      // Already settled by someone else (race condition)
      return { ok: true, status: "duplicate", reason: "duplicate", claimId: claimInsert.data.id };
    }
  } catch (error) {
    await logAutomation({
      eventType: "wallet_credit",
      status: "error",
      source: "gemiad_feed_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: error instanceof Error ? error.message : "Wallet credit failed",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        eventId: eventId || null,
        eventName: eventName || null,
        txid,
        dedupKey,
        postbackPayout: postbackPayoutUsd,
        creditedAmount: reward,
        creditReason,
        userIp,
        sourceIp,
        leftPendingForReview: true,
      },
    });
    return { ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }

  // 14. Log success
  await logAutomation({
    eventType: "wallet_credit",
    status: "success",
    source: "gemiad_feed_postback",
    userId,
    referenceId: claimInsert.data.id,
    message: `Credited $${reward.toFixed(2)} for offer ${offer.title} (${creditReason})`,
    context: {
      offerId: offer.id,
      externalOfferId,
      offerName,
      eventId: eventId || null,
      eventName: eventName || null,
      txid,
      dedupKey,
      postbackPayout: postbackPayoutUsd,
      creditedAmount: reward,
      creditReason,
      rewardParam: rewardStr,
      userIp,
      sourceIp,
      sub1,
      sub2,
    },
  });

  // 14a. Log offer task completion if applicable
  if (offerTask) {
    await processOfferTaskCompletion({
      offerTaskId: offerTask.id,
      offerId: offer.id,
      userId,
      offerClaimId: claimInsert.data.id,
      networkPayoutUsd: postbackPayoutUsd,
      rewardAmount: reward,
      providerSlug: "gemiad",
      externalLeadId: dedupKey,
    });
  }

  // 15. Pay referral milestone (non-fatal)
  try {
    await payReferralMilestone(userId, "earning", "Referral: friend's first earning");
  } catch {
    // Non-fatal
  }

  return { ok: true, status: "credited", reward, claimId: claimInsert.data.id };
}

async function logError(
  reason: string,
  offerId: string | null,
  userId: string | null,
  externalOfferId: string | null,
  txid: string | null,
  sourceIp: string | null,
  extra?: Record<string, unknown>,
): Promise<void> {
  // Validate userId is a UUID before passing to automation_logs.user_id column
  // If not valid, pass null and include raw value in context
  const isValidUserUuid = userId ? isValidUuid(userId) : false;
  
  await logAutomation({
    eventType: "sdk_postback",
    status: "error",
    source: "gemiad_feed_postback",
    userId: isValidUserUuid ? userId : null,
    message: `GemiAd feed postback rejected: ${reason}`,
    context: { 
      offerId, 
      externalOfferId, 
      txid, 
      sourceIp, 
      userIdRaw: userId,  // Always include raw userId in context
      ...extra 
    },
  });
}
