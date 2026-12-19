/**
 * CPAlead Offer Feed/Wall postback processor.
 * 
 * Security:
 * - Password verification: ?password={POSTBACK_PASSWORD} (constant-time comparison)
 * - Optional IP allowlist: 34.69.179.33 (enabled via CPALEAD_IP_CHECK=true)
 * - Must respond HTTP 200 "OK" or "1" for success, duplicate, reversal, unknown_offer, unknown_user
 * - Idempotent: retries on non-200 status
 * - Rejects if CPALEAD_POSTBACK_PASSWORD is not configured (never runs unauthenticated)
 * 
 * Source detection:
 * - subid2="feed" → Feed offer (uses offers table)
 * - subid2="wall" → SDK wall offer (routes to SDK postback pipeline)
 * 
 * Postback parameters (macros from CPAlead):
 * - subid: User UUID
 * - subid2: Source type ("feed" or "wall")
 * - campaign_id: Campaign/offer ID
 * - campaign_name: Offer name (logged only)
 * - payout: Network payout in USD (positive for credit, negative for reversal)
 * - lead_id: Transaction ID (deduplication key)
 * - txid: Transaction ID (fallback for feed if lead_id missing)
 * - password: Postback password (from CPALEAD_POSTBACK_PASSWORD env var)
 * - ip: User's IP address (logged only)
 * - country: User's country code (logged only)
 * - action: Action type (logged only)
 * 
 * Reversal handling:
 * - payout < 0: Do not credit, wallet untouched
 * - Log the reversal for audit purposes
 * - Can use API key to query reversal details if needed
 */

import { timingSafeEqual } from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { payReferralMilestone } from "@/lib/coinquest.server";
import { settleOfferClaimRpc } from "@/lib/wallet/rpc.server";
import { logAutomation } from "@/lib/automation/logs.server";

export type CPAleadPostbackResult = {
  ok: boolean;
  status: "credited" | "duplicate" | "rejected";
  reason?: string;
  reward?: number;
  claimId?: string;
};

export type CPAleadPostbackParams = {
  subid: string;
  subid2?: string;
  campaign_id: string;
  campaign_name?: string;
  payout: string;
  lead_id?: string;
  txid?: string;
  password: string;
  ip?: string;
  country?: string;
  action?: string;
};

/**
 * Constant-time string comparison to prevent timing attacks.
 */
function secureEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Validate UUID format (RFC 4122).
 */
function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Process CPAlead feed/wall postback.
 * 
 * Flow:
 * 1. Verify postback password
 * 2. Validate required parameters and UUID format
 * 3. Check payout for reversal
 * 4. Find offer by provider=cpalead and external_offer_id=campaign_id
 * 5. Validate user UUID exists
 * 6. Dedupe on (provider_slug='cpalead', external_lead_id=txid)
 * 7. Credit wallet using existing offer claim settlement logic
 */
export async function processCPAleadPostback(
  params: CPAleadPostbackParams,
  sourceIp: string | null,
): Promise<CPAleadPostbackResult> {
  const {
    subid: userId,
    subid2,
    campaign_id: externalOfferId,
    campaign_name: offerName,
    payout: payoutStr,
    lead_id,
    txid: txidParam,
    password: providedPassword,
    ip: userIp,
    country,
    action,
  } = params;

  // Determine transaction ID: lead_id preferred, fallback to txid
  const txid = lead_id || txidParam || "";
  const source = subid2 === "wall" ? "wall" : "feed";

  // 1. MUST have password configured - never run unauthenticated
  const postbackPassword = process.env["CPALEAD_POSTBACK_PASSWORD"];
  if (!postbackPassword) {
    await logError("password_not_configured", null, userId, externalOfferId, txid, sourceIp, { userIp, source });
    return { ok: false, status: "rejected", reason: "password_not_configured" };
  }

  // 2. Constant-time password verification
  if (!secureEquals(postbackPassword, providedPassword)) {
    await logError("invalid_password", null, userId, externalOfferId, txid, sourceIp, { userIp, source });
    return { ok: false, status: "rejected", reason: "invalid_password" };
  }

  // 3. Optional IP allowlist (enabled via CPALEAD_IP_CHECK=true)
  const ipCheckEnabled = process.env["CPALEAD_IP_CHECK"] === "true";
  const allowedIp = "34.69.179.33";
  
  if (ipCheckEnabled && sourceIp !== allowedIp) {
    await logError("invalid_source_ip", null, userId, externalOfferId, txid, sourceIp, { 
      expectedIp: allowedIp,
      userIp,
      source,
    });
    return { ok: false, status: "rejected", reason: "invalid_source_ip" };
  }

  // 4. Route wall postbacks to SDK pipeline
  if (source === "wall") {
    const { processSdkPostback } = await import("@/lib/automation/postback.server");
    
    // Pass ORIGINAL CPAlead query params so adapter can read them
    const result = await processSdkPostback({
      slug: "cpalead",
      params: {
        subid: userId,
        subid2,
        lead_id,
        campaign_id: externalOfferId,
        campaign_name: offerName,
        payout: payoutStr,
        password: providedPassword,
        ip: userIp,
        country,
        action,
      },
      headers: {},
      rawBody: "",
      sourceIp,
    });

    await logAutomation({
      eventType: "sdk_postback",
      status: result.ok ? "success" : (result.reason === "invalid_password" ? "error" : "warning"),
      source: "cpalead_postback_wall",
      userId: result.ok ? userId : (isValidUuid(userId) ? userId : null),
      message: `CPAlead wall postback ${result.status}`,
      context: {
        externalOfferId,
        offerName,
        txid,
        payout: payoutStr,
        result,
        userIp,
        country,
        sourceIp,
      },
    });

    // For wall postbacks: Handle errors properly
    // - Bad/missing password: 401 (not retriable)
    // - Unknown user/offer, invalid params: 200 OK (not retriable)
    // - Database/wallet errors: Return error so CPAlead retries
    if (!result.ok) {
      if (result.reason === "invalid_password" || result.reason === "password_not_configured") {
        return {
          ok: false,
          status: "rejected" as const,
          reason: result.reason,
        };
      }
      
      // Check if this is a retriable error (DB/wallet issues)
      const retriableReasons = ["wallet_credit_failed", "database_error", "conversion_insert_failed"];
      if (retriableReasons.includes(result.reason || "")) {
        // Return error (5xx) so CPAlead retries
        return {
          ok: false,
          status: "rejected" as const,
          reason: result.reason,
        };
      }
      
      // Unknown user, unknown provider, invalid params: 200 OK (don't retry)
      return {
        ok: true,
        status: "rejected" as const,
        reason: result.reason,
      };
    }

    return {
      ok: true,
      status: result.status as "credited" | "duplicate" | "rejected",
      reason: result.reason,
      reward: result.reward,
      claimId: result.conversionId,
    };
  }

  // 5. Validate required parameters for feed postbacks
  if (!userId || !externalOfferId || !txid || !payoutStr) {
    await logError("missing_parameters", null, userId, externalOfferId, txid, sourceIp, {
      hasUserId: Boolean(userId),
      hasCampaignId: Boolean(externalOfferId),
      hasTxid: Boolean(txid),
      hasPayout: Boolean(payoutStr),
      userIp,
      source,
    });
    // Return 200 OK to prevent retry
    return { ok: true, status: "rejected", reason: "missing_parameters" };
  }

  // 6. Validate UUID format before DB query
  if (!isValidUuid(userId)) {
    await logError("invalid_user_uuid", null, userId, externalOfferId, txid, sourceIp, { userIp });
    // Return 200 OK to prevent retry
    return { ok: true, status: "rejected", reason: "invalid_user_uuid" };
  }

  // 7. Validate payout is a finite number
  const payoutAmount = Number.parseFloat(payoutStr);
  if (!Number.isFinite(payoutAmount)) {
    await logError("invalid_payout", null, userId, externalOfferId, txid, sourceIp, {
      payout: payoutStr,
      userIp,
    });
    // Return 200 OK to prevent retry
    return { ok: true, status: "rejected", reason: "invalid_payout" };
  }

  // 8. Check for reversal: payout < 0
  if (payoutAmount < 0) {
    // Check if there's an offer task completion to reverse
    const { data: offer } = await supabaseAdmin
      .from("offers")
      .select("id, external_offer_id, offer_providers!inner(slug)")
      .eq("external_offer_id", externalOfferId)
      .eq("offer_providers.slug", "cpalead")
      .maybeSingle();

    if (offer) {
      const { getActiveOfferTask, reverseOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
      const offerTask = await getActiveOfferTask(offer.id);
      
      if (offerTask && userId) {
        await reverseOfferTaskCompletion(offerTask.id, userId, offer.id);
        await logAutomation({
          eventType: "sdk_postback",
          status: "warning",
          source: "cpalead_postback",
          userId,
          message: "CPAlead offer task reversed",
          context: {
            offerTaskId: offerTask.id,
            externalOfferId,
            offerName,
            txid,
            payout: payoutAmount,
            action,
            userIp,
            country,
            sourceIp,
          },
        });
      }
    }

    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "cpalead_postback",
      userId,
      message: "CPAlead reversal received (not credited)",
      context: {
        externalOfferId,
        offerName,
        txid,
        payout: payoutAmount,
        action,
        userIp,
        country,
        sourceIp,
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
    // Return 200 OK to prevent retry
    return { ok: true, status: "rejected", reason: "invalid_payout_amount" };
  }

  // 9. Find offer by external_offer_id and provider
  const offerQuery = await supabaseAdmin
    .from("offers")
    .select("id, title, reward_amount, network_payout, revenue_share, is_active, provider_id, offer_providers!inner(slug)")
    .eq("external_offer_id", externalOfferId)
    .eq("offer_providers.slug", "cpalead")
    .maybeSingle();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const offer = offerQuery.data as any;
  if (!offer) {
    await logError("offer_not_found", null, userId, externalOfferId, txid, sourceIp, {
      offerName,
      userIp,
    });
    // Return 200 OK to prevent retry (unknown offer)
    return { ok: true, status: "rejected", reason: "offer_not_found" };
  }

  if (!offer.is_active) {
    await logError("offer_inactive", offer.id, userId, externalOfferId, txid, sourceIp, {
      offerName,
      userIp,
    });
    // Return 200 OK to prevent retry
    return { ok: true, status: "rejected", reason: "offer_inactive" };
  }

  // 9a. Check for active offer task (Network Offer Tasks feature)
  const { getActiveOfferTask, processOfferTaskCompletion } = await import("@/lib/offer-tasks.server");
  const offerTask = await getActiveOfferTask(offer.id);

  // 10. Validate user exists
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
    // Return 200 OK to prevent retry (unknown user)
    return { ok: true, status: "rejected", reason: "user_not_found" };
  }

  // 11. Calculate reward - offer task overrides normal reward calculation
  let reward: number;
  let creditReason: string;
  
  if (offerTask) {
    // Network Offer Task: Use fixed reward from task, skip normal calculation
    reward = Number(offerTask.reward_amount);
    creditReason = `offer_task (fixed reward: $${reward})`;
    
    await logAutomation({
      eventType: "sdk_postback",
      status: "info",
      source: "cpalead_postback",
      userId,
      message: "CPAlead offer task completion - using fixed reward",
      context: {
        offerId: offer.id,
        offerTaskId: offerTask.id,
        externalOfferId,
        txid,
        postbackPayout: payoutAmount,
        networkPayout: offer.network_payout,
        normalReward: offer.reward_amount,
        taskReward: reward,
        reason: creditReason,
      },
    });
  } else {
    // Normal path: Use database reward_amount
    reward = Number(offer.reward_amount);
    creditReason = "offer_reward_amount";
  }
  
  // 12. Apply caps
  const AUTO_CREDIT_CAP = Number(process.env["AUTO_CREDIT_CAP"]) || 50.0;
  const AUTO_CREDIT_HARD_LIMIT = Number(process.env["AUTO_CREDIT_HARD_LIMIT"]) || 2000.0;
  
  const exceedsHardLimit = reward > AUTO_CREDIT_HARD_LIMIT;
  const exceedsSoftCap = reward > AUTO_CREDIT_CAP;
  const requiresManualReview = exceedsHardLimit || exceedsSoftCap;

  // 13. Check for duplicate
  const existingClaim = await supabaseAdmin
    .from("offer_claims")
    .select("id, status")
    .eq("provider_slug", "cpalead")
    .eq("external_lead_id", txid)
    .maybeSingle();

  if (existingClaim.data) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: "cpalead_postback",
      userId,
      referenceId: existingClaim.data.id,
      message: "Duplicate CPAlead postback ignored",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        txid,
        userIp,
        sourceIp,
      },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", claimId: existingClaim.data.id };
  }

  // 14. Insert pending claim with dedup fields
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
      provider_slug: "cpalead",
      external_lead_id: txid,
      admin_note: adminNote,
    } as never)
    .select("id")
    .maybeSingle();

  if (claimInsert.error || !claimInsert.data) {
    // Unique constraint collision = concurrent duplicate
    return { ok: true, status: "duplicate", reason: "duplicate" };
  }

  // 15. If amount exceeds cap, leave pending for manual review (do NOT credit wallet)
  if (requiresManualReview) {
    const capType = exceedsHardLimit ? "hard limit" : "soft cap";
    const capValue = exceedsHardLimit ? AUTO_CREDIT_HARD_LIMIT : AUTO_CREDIT_CAP;
    
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: "cpalead_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: `Claim $${reward.toFixed(2)} exceeds ${capType} ($${capValue}), pending manual review`,
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        txid,
        postbackPayout: payoutAmount,
        creditedAmount: reward,
        autoCreditCap: AUTO_CREDIT_CAP,
        autoCreditHardLimit: AUTO_CREDIT_HARD_LIMIT,
        exceedsHardLimit,
        exceedsSoftCap,
        creditReason,
        action,
        userIp,
        country,
        sourceIp,
      },
    });
    return { ok: true, status: "credited", reward, claimId: claimInsert.data.id };
  }

  // 16. Settle claim and credit wallet atomically
  try {
    const settled = await settleOfferClaimRpc({
      claimId: claimInsert.data.id,
      decision: "approved",
      note: `Auto-credited via CPAlead postback (${creditReason})`,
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
      source: "cpalead_postback",
      userId,
      referenceId: claimInsert.data.id,
      message: error instanceof Error ? error.message : "Wallet credit failed",
      context: {
        offerId: offer.id,
        externalOfferId,
        offerName,
        txid,
        postbackPayout: payoutAmount,
        creditedAmount: reward,
        creditReason,
        action,
        userIp,
        country,
        sourceIp,
        leftPendingForReview: true,
      },
    });
    return { ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }

  // 17. Log success
  await logAutomation({
    eventType: "wallet_credit",
    status: "success",
    source: "cpalead_postback",
    userId,
    referenceId: claimInsert.data.id,
    message: `Credited $${reward.toFixed(2)} for offer ${offer.title} (${creditReason})`,
    context: {
      offerId: offer.id,
      externalOfferId,
      offerName,
      txid,
      postbackPayout: payoutAmount,
      creditedAmount: reward,
      creditReason,
      action,
      userIp,
      country,
      sourceIp,
    },
  });

  // 17a. Log offer task completion if applicable
  if (offerTask) {
    await processOfferTaskCompletion({
      offerTaskId: offerTask.id,
      offerId: offer.id,
      userId,
      offerClaimId: claimInsert.data.id,
      networkPayoutUsd: payoutAmount,
      rewardAmount: reward,
      providerSlug: "cpalead",
      externalLeadId: txid,
    });
  }

  // 18. Pay referral milestone (non-fatal)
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
    source: "cpalead_postback",
    userId: isValidUserUuid ? userId : null,
    message: `CPAlead postback rejected: ${reason}`,
    context: { 
      offerId, 
      externalOfferId, 
      txid, 
      sourceIp, 
      userIdRaw: userId,
      ...extra 
    },
  });
}
