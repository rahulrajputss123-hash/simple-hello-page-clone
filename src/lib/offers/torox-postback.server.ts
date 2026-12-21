/**
 * Torox Offer Feed postback processor.
 * 
 * Security:
 * - MD5 signature verification: sig = md5(oid + "-" + user_id + "-" + TOROX_FEED_TOKEN)
 * - IP allowlist: 44.212.211.226 (Torox postback source)
 * - Must respond "1" for success/duplicate/reversal, "0" for failure
 * - Idempotent: Torox retries on non-"1" response
 * 
 * Postback parameters:
 * - id: Conversion ID (deduplication key)
 * - oid: Offer ID (external_offer_id)
 * - amount: Offer amount (USD)
 * - currency_name: Currency name (logged only)
 * - user_id: User UUID
 * - payout: Publisher revenue in USD (positive for credit, negative for reversal)
 * - o_name: Offer name (logged only)
 * - sig: MD5 signature (lowercase hex)
 * - package_id: Package/app ID (logged only)
 * - ip_address: User's IP address (logged only)
 * - event: Event name (logged only)
 * - subid1, subid2, subid3: Optional tracking params (logged only)
 * - click_ts: Click timestamp (logged only)
 * - conversion_ts: Conversion timestamp (logged only)
 * 
 * Reversal handling:
 * - payout < 0 OR amount < 0: Do not credit, wallet untouched
 * - Log the reversal for audit purposes
 * - Return "1" to acknowledge (stop retries)
 */

import { createHash, timingSafeEqual } from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { payReferralMilestone } from "@/lib/coinquest.server";
import { settleOfferClaimRpc } from "@/lib/wallet/rpc.server";
import { logAutomation } from "@/lib/automation/logs.server";
import { creditAdditionalOfferEvent, isUserOfferConflict } from "./multi-event-credit.server";

export type ToroxPostbackResult = {
  ok: boolean;
  status: "credited" | "duplicate" | "rejected";
  reason?: string;
  reward?: number;
  claimId?: string;
};

export type ToroxPostbackParams = {
  id: string;
  oid: string;
  amount?: string;
  currency_name?: string;
  user_id: string;
  payout: string;
  o_name?: string;
  sig: string;
  package_id?: string;
  ip_address?: string;
  event?: string;
  subid1?: string;
  subid2?: string;
  subid3?: string;
  click_ts?: string;
  conversion_ts?: string;
};

const TOROX_SOURCE_IP = "44.212.211.226";

/**
 * Validate UUID format (RFC 4122).
 */
function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/**
 * MD5 hash helper (lowercase hex).
 */
function md5Hex(data: string): string {
  return createHash("md5").update(data, "utf8").digest("hex").toLowerCase();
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
 * Process Torox feed postback.
 * 
 * Flow:
 * 1. Verify source IP is 44.212.211.226
 * 2. Verify MD5 signature = md5(oid + "-" + user_id + "-" + TOROX_FEED_TOKEN)
 * 3. Validate required parameters and UUID format
 * 4. Check payout and amount for reversal
 * 5. Find offer by provider=torox and external_offer_id
 * 6. Validate user UUID exists
 * 7. Dedupe on (provider_slug='torox', external_lead_id=id)
 * 8. Credit wallet using existing offer claim settlement logic
 */
export async function processToroxPostback(
  params: ToroxPostbackParams,
  sourceIp: string | null,
): Promise<ToroxPostbackResult> {
  const {
    id: conversionId,
    oid: externalOfferId,
    amount: amountStr,
    currency_name: currencyName,
    user_id: userId,
    payout: payoutStr,
    o_name: offerName,
    sig: providedSig,
    package_id: packageId,
    ip_address: userIp,
    event,
    subid1,
    subid2,
    subid3,
    click_ts: clickTs,
    conversion_ts: conversionTs,
  } = params;

  // 1. Verify source IP
  if (sourceIp !== TOROX_SOURCE_IP) {
    await logError("invalid_source_ip", null, userId, null, conversionId, sourceIp, {
      expectedIp: TOROX_SOURCE_IP,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_source_ip" };
  }

  // 2. Verify signature
  const token = process.env["TOROX_FEED_TOKEN"];
  if (!token) {
    await logError("token_not_configured", null, userId, null, conversionId, sourceIp, { userIp });
    return { ok: false, status: "rejected", reason: "token_not_configured" };
  }

  // sig = md5(oid + "-" + user_id + "-" + token)
  const signatureString = `${externalOfferId}-${userId}-${token}`;
  const expectedSig = md5Hex(signatureString);

  if (!secureEquals(expectedSig, providedSig)) {
    await logError("invalid_signature", null, userId, externalOfferId, conversionId, sourceIp, {
      providedSig,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_signature" };
  }

  // 3. Validate required parameters
  if (!userId || !externalOfferId || !conversionId || !payoutStr) {
    await logError("missing_parameters", null, userId, externalOfferId, conversionId, sourceIp, {
      hasUserId: Boolean(userId),
      hasOfferId: Boolean(externalOfferId),
      hasConversionId: Boolean(conversionId),
      hasPayout: Boolean(payoutStr),
      userIp,
    });
    return { ok: false, status: "rejected", reason: "missing_parameters" };
  }

  // 4. Validate UUID format before DB query
  if (!isValidUuid(userId)) {
    await logError("invalid_user_uuid", null, userId, externalOfferId, conversionId, sourceIp, { userIp });
    return { ok: false, status: "rejected", reason: "invalid_user_uuid" };
  }

  // 5. Validate payout is a finite number
  const payoutAmount = Number.parseFloat(payoutStr);
  if (!Number.isFinite(payoutAmount)) {
    await logError("invalid_payout", null, userId, externalOfferId, conversionId, sourceIp, {
      payout: payoutStr,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_payout" };
  }

  // 6. Parse amount if provided
  const offerAmount = amountStr ? Number.parseFloat(amountStr) : null;

  // 7. Check for reversal: payout < 0 OR amount < 0
  const isReversal = payoutAmount < 0 || (offerAmount !== null && offerAmount < 0);

  if (isReversal) {
    // Check if there's an offer task completion to reverse
    const { data: offer } = await supabaseAdmin
      .from("offers")
      .select("id, external_offer_id, offer_providers!inner(slug)")
      .eq("external_offer_id", externalOfferId)
      .eq("offer_providers.slug", "torox")
      .maybeSingle();

    if (offer) {
      const { getActiveOfferTask, reverseOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
      const offerTask = await getActiveOfferTask(offer.id);
      
      if (offerTask && userId) {
        await reverseOfferTaskCompletion(offerTask.id, userId, offer.id);
        await logAutomation({
          eventType: "sdk_postback",
          status: "warning",
          source: "torox_feed_postback",
          userId,
          message: "Torox offer task reversed",
          context: {
            offerTaskId: offerTask.id,
            externalOfferId,
            offerName,
            conversionId,
            payout: payoutAmount,
            amount: offerAmount,
            userIp,
            sourceIp,
          },
        });
      }
    }

    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "torox_feed_postback",
      userId,
      message: "Torox reversal received (not credited)",
      context: {
        externalOfferId,
        offerName,
        conversionId,
        payout: payoutAmount,
        amount: offerAmount,
        currencyName,
        packageId,
        event,
        userIp,
        sourceIp,
        subid1,
        subid2,
        subid3,
        clickTs,
        conversionTs,
      },
    });
    // Return success (reversal acknowledged) but do NOT credit
    return { ok: true, status: "rejected", reason: "reversal" };
  }

  // Validate payout > 0 for credit
  if (payoutAmount <= 0) {
    await logError("invalid_payout_amount", null, userId, externalOfferId, conversionId, sourceIp, {
      payout: payoutAmount,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "invalid_payout_amount" };
  }

  // 8. Find offer by external_offer_id and provider
  const offerQuery = await supabaseAdmin
    .from("offers")
    .select("id, title, reward_amount, network_payout, revenue_share, raw_payload, is_active, provider_id, offer_providers!inner(slug)")
    .eq("external_offer_id", externalOfferId)
    .eq("offer_providers.slug", "torox")
    .maybeSingle();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const offer = offerQuery.data as any;
  if (!offer) {
    await logError("offer_not_found", null, userId, externalOfferId, conversionId, sourceIp, {
      offerName,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "offer_not_found" };
  }

  // Note: Unlike gemiad, we don't reject inactive offers since user may have clicked before deactivation

  // 8a. Check for active offer task (Network Offer Tasks feature)
  const { getActiveOfferTask, processOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
  const offerTask = await getActiveOfferTask(offer.id);

  // 9. Validate user exists
  const userQuery = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", userId)
    .maybeSingle();

  if (!userQuery.data) {
    await logError("user_not_found", offer.id, userId, externalOfferId, conversionId, sourceIp, {
      offerName,
      userIp,
    });
    return { ok: false, status: "rejected", reason: "user_not_found" };
  }

  // 10. Determine if multi-event offer
  const rawOfferData = offer.raw_payload || {};
  const events = Array.isArray(rawOfferData.events) ? rawOfferData.events : [];
  const isMultiEvent = events.length > 1;
  
  // 10a. Calculate reward - offer task overrides normal reward calculation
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
      source: "torox_feed_postback",
      userId,
      message: "Torox offer task completion - using fixed reward",
      context: {
        offerId: offer.id,
        offerTaskId: offerTask.id,
        externalOfferId,
        conversionId,
        event: event || null,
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
      source: "torox_feed_postback",
      userId,
      message: `Using postback payout for ${isMultiEvent ? 'multi-event' : 'low-payout'} offer`,
      context: {
        offerId: offer.id,
        externalOfferId,
        conversionId,
        event: event || null,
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
  
  // 10b. Apply caps
  const AUTO_CREDIT_CAP = Number(process.env["AUTO_CREDIT_CAP"]) || 50.0;
  const AUTO_CREDIT_HARD_LIMIT = Number(process.env["AUTO_CREDIT_HARD_LIMIT"]) || 2000.0;
  
  // Hard limit applies to all paths
  const exceedsHardLimit = reward > AUTO_CREDIT_HARD_LIMIT;
  
  // Soft cap only applies to guard path (multi-event or low payout)
  const exceedsSoftCap = shouldUsePostbackPayout && reward > AUTO_CREDIT_CAP;
  
  const requiresManualReview = exceedsHardLimit || exceedsSoftCap;

  // 11. Check for duplicate - include event in dedup key for multi-event offers
  const dedupKey = isMultiEvent && event 
    ? `${conversionId}:${event}` 
    : conversionId;
    
  const existingClaim = await supabaseAdmin
    .from("offer_claims")
    .select("id, status")
    .eq("provider_slug", "torox")
    .eq("external_lead_id", dedupKey)
    .maybeSingle();

  if (existingClaim.data) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "torox_feed_postback",
      userId,
      referenceId: existingClaim.data.id,
      message: "Duplicate Torox postback ignored",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        conversionId,
        event: event || null,
        dedupKey,
        userIp,
        sourceIp,
      },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", claimId: existingClaim.data.id };
  }

  // 12. Insert pending claim with dedup fields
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
      provider_slug: "torox",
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
        provider: "torox",
        logSource: "torox_feed_postback",
        userId,
        offerId: offer.id,
        offerTitle: offer.title,
        dedupKey,
        reward,
        requiresManualReview,
        context: { externalOfferId, conversionId, event: event || null, sourceIp },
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
        source: "torox_feed_postback",
        userId,
        message: `torox claim insert failed: ${claimInsert.error.message}`,
        context: { dedupKey, externalOfferId },
      });
      return { ok: false, status: "rejected", reason: "claim_insert_failed" };
    }
    // Unique constraint collision = concurrent duplicate
    return { ok: true, status: "duplicate", reason: "duplicate" };
  }

  // 13. If amount exceeds cap, leave pending for manual review (do NOT credit wallet)
  if (requiresManualReview) {
    const capType = exceedsHardLimit ? "hard limit" : "soft cap";
    const capValue = exceedsHardLimit ? AUTO_CREDIT_HARD_LIMIT : AUTO_CREDIT_CAP;
    
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: "torox_feed_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: `Claim $${reward.toFixed(2)} exceeds ${capType} ($${capValue}), pending manual review`,
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        conversionId,
        event: event || null,
        dedupKey,
        postbackPayout: postbackPayoutUsd,
        creditedAmount: reward,
        autoCreditCap: AUTO_CREDIT_CAP,
        autoCreditHardLimit: AUTO_CREDIT_HARD_LIMIT,
        exceedsHardLimit,
        exceedsSoftCap,
        creditReason,
        networkPayout: payoutAmount,
        offerAmount,
        currencyName,
        packageId,
        userIp,
        sourceIp,
        subid1,
        subid2,
        subid3,
        clickTs,
        conversionTs,
      },
    });
    return { ok: true, status: "credited", reward, claimId: claimInsert.data.id };
  }

  // 14. Settle claim and credit wallet atomically
  // 14. Settle claim and credit wallet atomically
  try {
    const settled = await settleOfferClaimRpc({
      claimId: claimInsert.data.id,
      decision: "approved",
      note: `Auto-credited via Torox feed postback (${creditReason})`,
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
      source: "torox_feed_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: error instanceof Error ? error.message : "Wallet credit failed",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        conversionId,
        event: event || null,
        dedupKey,
        postbackPayout: postbackPayoutUsd,
        creditedAmount: reward,
        creditReason,
        networkPayout: payoutAmount,
        offerAmount,
        currencyName,
        packageId,
        userIp,
        sourceIp,
        subid1,
        subid2,
        subid3,
        clickTs,
        conversionTs,
        leftPendingForReview: true,
      },
    });
    return { ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }

  // 15. Log success
  await logAutomation({
    eventType: "wallet_credit",
    status: "success",
    source: "torox_feed_postback",
    userId,
    referenceId: claimInsert.data.id,
    message: `Credited $${reward.toFixed(2)} for offer ${offer.title} (${creditReason})`,
    context: {
      offerId: offer.id,
      externalOfferId,
      offerName,
      conversionId,
      event: event || null,
      dedupKey,
      postbackPayout: postbackPayoutUsd,
      creditedAmount: reward,
      creditReason,
      networkPayout: payoutAmount,
      offerAmount,
      currencyName,
      packageId,
      userIp,
      sourceIp,
      subid1,
      subid2,
      subid3,
      clickTs,
      conversionTs,
    },
  });

  // 15a. Log offer task completion if applicable
  if (offerTask) {
    await processOfferTaskCompletion({
      offerTaskId: offerTask.id,
      offerId: offer.id,
      userId,
      offerClaimId: claimInsert.data.id,
      networkPayoutUsd: postbackPayoutUsd,
      rewardAmount: reward,
      providerSlug: "torox",
      externalLeadId: dedupKey,
    });
  }

  // 16. Pay referral milestone (non-fatal)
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
  conversionId: string | null,
  sourceIp: string | null,
  extra?: Record<string, unknown>,
): Promise<void> {
  await logAutomation({
    eventType: "sdk_postback",
    status: "error",
    source: "torox_feed_postback",
    userId,
    message: `Torox feed postback rejected: ${reason}`,
    context: { offerId, externalOfferId, conversionId, sourceIp, ...extra },
  });
}
