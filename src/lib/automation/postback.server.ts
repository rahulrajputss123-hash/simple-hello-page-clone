import { createHmac, timingSafeEqual, createHash } from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";

import { payReferralMilestone } from "../coinquest.server";
import { creditSdkConversionRpc, deterministicReferenceId, reverseSdkConversionRpc, walletApply } from "../wallet/rpc.server";
import {
  convertSdkCurrency,
  type Json,
  type JsonObject,
  type SdkOfferwallProvider,
} from "../sdk-offerwall/types";
import { getSdkAdapter } from "../sdk-offerwall/registry.server";
import { logAutomation } from "./logs.server";
import { normalizeQuest } from "../quest-normalize";

export type PostbackResult = {
  ok: boolean;
  status: "credited" | "duplicate" | "rejected" | "pending" | "reversed";
  reason?: string;
  reward?: number;
  conversionId?: string;
};

export type PostbackRequest = {
  slug: string;
  params: Record<string, string>;
  rawBody: string;
  headers: Record<string, string>;
  sourceIp: string | null;
};

/** Copy of postback params without the secret-carrying keys. */
function redactParams(params: Record<string, string>, keys: string[] | undefined): Record<string, string> {
  if (!keys || keys.length === 0) return params;
  return Object.fromEntries(Object.entries(params).filter(([k]) => !keys.includes(k)));
}
function secretValue(ref: string | null | undefined): string | null {
  if (!ref) return null;
  return process.env[ref] ?? null;
}

function signatureMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Computes the expected postback signature for a provider.
 * - AdswedMedia: PLAIN concatenated MD5 of subId + transId + reward + secret
 *   (raw string concatenation, then md5 hex — NOT HMAC).
 * - Everyone else (Affike / OGAds / …): HMAC-SHA256 over the raw body, or the
 *   txid:user:amount base. Unchanged.
 */
function expectedSignature(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  secret: string,
): string {
  if (provider.slug === "adswedmedia") {
    const subId = req.params[provider.user_id_param] ?? "";
    const transId = req.params[provider.transaction_id_param] ?? "";
    const reward = req.params[provider.reward_param] ?? "";
    return createHash("md5").update(`${subId}${transId}${reward}${secret}`).digest("hex");
  }
  const base =
    req.rawBody && req.rawBody.length > 0 ? req.rawBody : signatureBase(provider, req.params);
  return createHmac("sha256", secret).update(base).digest("hex");
}

/** Verifies caller authenticity according to the provider's postback auth mode. */
function verifyCaller(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
): { ok: boolean; reason?: string; signatureValid: boolean | null } {
  const mode = provider.postback_auth_mode;
  let signatureValid: boolean | null = null;

  if (mode === "ip_allowlist" || mode === "signature_and_ip") {
    const allow = provider.postback_ip_allowlist ?? [];
    if (allow.length === 0) return { ok: false, reason: "ip_allowlist_empty", signatureValid };
    if (!req.sourceIp || !allow.includes(req.sourceIp)) {
      return { ok: false, reason: "ip_not_allowed", signatureValid };
    }
  }

  if (mode === "signature" || mode === "signature_and_ip") {
    const secret = secretValue(provider.postback_signature_secret_ref);
    if (!secret) return { ok: false, reason: "signature_secret_missing", signatureValid };
    const provided =
      req.params["signature"] ??
      req.params["sig"] ??
      req.headers["x-signature"] ??
      req.headers["x-postback-signature"] ??
      req.headers["x-callback-signature"] ??
      "";
    const expected = expectedSignature(provider, req, secret);
    signatureValid = provided.length > 0 && signatureMatches(expected, provided.toLowerCase());
    if (!signatureValid) return { ok: false, reason: "invalid_signature", signatureValid };
  }

  return { ok: true, signatureValid };
}

/** Deterministic signing base for query-style postbacks: txid + user + amount. */
function signatureBase(provider: SdkOfferwallProvider, params: Record<string, string>): string {
  return [
    params[provider.transaction_id_param] ?? "",
    params[provider.user_id_param] ?? "",
    params[provider.reward_param] ?? "",
  ].join(":");
}

/** Maps the provider's user reference to an internal user id. */
async function resolveUserId(
  provider: SdkOfferwallProvider,
  userRef: string,
): Promise<string | null> {
  if (!userRef) return null;
  const mode = provider.user_identity_mode;

  if (mode === "user_uuid") {
    const res = await supabaseAdmin.from("profiles").select("id").eq("id", userRef).maybeSingle();
    return res.data?.id ?? null;
  }

  if (mode === "referral_code") {
    const res = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("referral_code", userRef.toUpperCase())
      .maybeSingle();
    return res.data?.id ?? null;
  }

  if (mode === "hashed_uuid") {
    const salt = secretValue(provider.user_identity_salt_ref) ?? "";
    const res = await supabaseAdmin.from("profiles").select("id").limit(20000);
    const target = userRef.toLowerCase();
    for (const row of res.data ?? []) {
      const hash = createHash("sha256").update(`${salt}${row.id}`).digest("hex");
      if (hash === target) return row.id;
    }
    return null;
  }

  // custom: providers map identity through extra_config.user_map (ref -> uuid)
  const map = provider.extra_config?.["user_map"];
  if (map && typeof map === "object" && !Array.isArray(map)) {
    const mapped = (map as Record<string, Json>)[userRef];
    if (typeof mapped === "string") return mapped;
  }
  return null;
}

async function recordRejection(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  fields: {
    transactionId: string;
    userRef: string;
    userId: string | null;
    currencyAmount: number;
    reason: string;
    signatureValid: boolean | null;
    status: "rejected" | "duplicate";
  },
): Promise<PostbackResult> {
  await supabaseAdmin.from("sdk_offerwall_conversions").upsert(
    {
      provider_id: provider.id,
      user_id: fields.userId,
      provider_transaction_id: fields.transactionId || `unknown-${Date.now()}`,
      provider_user_ref: fields.userRef || null,
      currency_amount: fields.currencyAmount,
      reward_amount: 0,
      status: fields.status,
      reject_reason: fields.reason,
      signature_valid: fields.signatureValid,
      source_ip: req.sourceIp,
      raw_payload: req.params as never,
      processed_at: new Date().toISOString(),
    },
    { onConflict: "provider_id,provider_transaction_id", ignoreDuplicates: true },
  );
  await logAutomation({
    eventType: "sdk_postback",
    status: fields.status === "duplicate" ? "warning" : "error",
    source: provider.slug,
    providerId: provider.id,
    userId: fields.userId,
    message: `Postback ${fields.status}: ${fields.reason}`,
    context: { transactionId: fields.transactionId, params: req.params as JsonObject },
  });
  return { ok: false, status: fields.status, reason: fields.reason };
}

/**
 * Credit normal wallet reward for a conversion (used as fallback when quest processing fails).
 */
async function creditNormalReward(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  parsed: { providerTransactionId: string; providerUserRef: string; providerOfferId?: string; currencyAmount: number; raw: JsonObject },
  auth: { ok: boolean; reason?: string; signatureValid: boolean | null },
  userId: string,
  conversionId: string,
  currencyAmount: number,
): Promise<PostbackResult> {
  const reward = convertSdkCurrency(provider, currencyAmount);

  if (reward <= 0) {
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({
        status: "rejected",
        reject_reason: "zero_reward",
        processed_at: new Date().toISOString(),
      })
      .eq("id", conversionId);
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Conversion produced a zero reward",
      context: { currencyAmount },
    });
    return { ok: false, status: "rejected", reason: "zero_reward" };
  }

  // Credit wallet
  let credit: Awaited<ReturnType<typeof creditSdkConversionRpc>>;
  try {
    credit = await creditSdkConversionRpc({
      conversionId,
      reward,
      description: `${provider.name} offerwall reward`,
      allowRetry: false,
    });
  } catch (error) {
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({
        status: "rejected",
        reject_reason: "wallet_credit_failed",
        processed_at: new Date().toISOString(),
      })
      .eq("id", conversionId);
    await logAutomation({
      eventType: "wallet_credit",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: error instanceof Error ? error.message : "Wallet credit failed",
    });
    return { ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }

  if (!credit.credited) {
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: `Conversion not credited: ${credit.reason ?? "unknown"}`,
    });
    return { ok: true, status: "duplicate", reason: credit.reason ?? "duplicate" };
  }

  await logAutomation({
    eventType: "wallet_credit",
    status: "success",
    source: provider.slug,
    providerId: provider.id,
    userId,
    referenceId: conversionId,
    message: `Credited $${reward.toFixed(2)} from ${provider.name}`,
    context: { currencyAmount, reward, transactionId: parsed.providerTransactionId },
  });

  // Referral automation
  try {
    await payReferralMilestone(userId, "earning", "Referral: friend's first earning");
  } catch (error) {
    await logAutomation({
      eventType: "referral_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: error instanceof Error ? error.message : "Referral automation failed",
    });
  }

  // Task automation
  try {
    const { recordTaskEvent } = await import("../tasks/engine.server");
    await recordTaskEvent({
      userId,
      eventType: "offerwall_earning",
      eventKey: conversionId,
      quantity: reward,
      metadata: { providerId: provider.id },
      providerId: provider.id,
    });
  } catch (error) {
    await logAutomation({
      eventType: "task_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: error instanceof Error ? error.message : "Task event recording failed",
    });
  }

  return { ok: true, status: "credited", reward, conversionId };
}

/**
 * Process a survey task postback.
 * Survey tasks use quest tokens but credit a fixed reward instead of the provider payout.
 * Completion is recorded in survey_task_completions with provider revenue logged.
 */
export async function processSurveyTaskPostback(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  parsed: { providerTransactionId: string; providerUserRef: string; providerOfferId?: string; currencyAmount: number; raw: JsonObject },
  userId: string,
  surveyTaskId: string,
  conversionId: string,
  currencyAmount: number,
  transactionKey: string,
): Promise<PostbackResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as unknown as { from: (t: string) => any };

  // Get survey task to get fixed reward amount
  const { data: surveyTask } = await db
    .from("survey_tasks")
    .select("*")
    .eq("id", surveyTaskId)
    .maybeSingle();

  if (!surveyTask || !surveyTask.is_active) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Survey task not found or inactive",
      context: { surveyTaskId, transactionKey },
    });
    return { ok: false, status: "rejected", reason: "survey_task_not_found" };
  }

  // Convert provider payout to USD for revenue tracking
  const providerRevenueUsd = convertSdkCurrency(provider, currencyAmount);
  const fixedRewardAmount = surveyTask.reward_amount;

  // Check if this is a reversal (CPX type=chargeback or TheoremReach reversal=true)
  const isReversal = parsed.raw?.type === "chargeback" || parsed.raw?.reversal === "true" || parsed.raw?.reversal === true;

  if (isReversal) {
    // Handle reversal: reverse the reward if it was previously credited
    const { data: existingCompletion } = await db
      .from("survey_task_completions")
      .select("*")
      .eq("network", surveyTask.network)
      .eq("provider_transaction_id", transactionKey)
      .eq("status", "completed")
      .maybeSingle();

    if (existingCompletion) {
      // Reverse the reward through the wallet function (same pattern as the SQL reversal functions
      // reverse_task_referral / referral_reverse_expired: negative amount, lifetime_earned taken
      // back, allowed to go below zero). user_transactions does not exist in production.
      const creditRef = deterministicReferenceId("cpx", "survey_task", transactionKey);
      const reversalRef = deterministicReferenceId("cpx", "survey_task_reversal", transactionKey);
      const reverseAmount = Number(existingCompletion.reward_paid ?? fixedRewardAmount);
      let reverseError: { message: string } | null = null;
      let reversedMoney = false;
      try {
        // Only take money back if the credit was really paid. Completions recorded before this fix
        // were never credited (the credit insert failed); debiting those would charge the user for
        // money they never received. Earlier-path credits are recognised by wallet_transaction_id.
        const { data: paid } = await db
          .from("wallet_transactions")
          .select("id")
          .eq("user_id", userId)
          .eq("source", "task")
          .eq("kind", "earned")
          .eq("reference_id", creditRef)
          .eq("status", "completed")
          .maybeSingle();
        if (paid || existingCompletion.wallet_transaction_id) {
          await walletApply({
            userId,
            amount: -reverseAmount,
            source: "task",
            kind: "reversal",
            description: `Survey task reversal: ${surveyTask.title}`,
            referenceId: reversalRef,
            lifetimeEarnedDelta: -reverseAmount,
            allowNegative: true,
          });
          reversedMoney = true;
        }
      } catch (err) {
        reverseError = { message: err instanceof Error ? err.message : String(err) };
      }

      if (reverseError) {
        await logAutomation({
          eventType: "survey_task",
          status: "error",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversionId,
          message: `Failed to reverse survey task reward: ${reverseError.message}`,
          context: { surveyTaskId, transactionKey, fixedRewardAmount },
        });
      } else {
        // Mark completion as reversed
        await db
          .from("survey_task_completions")
          .update({ status: "reversed", reversed_at: new Date().toISOString() } as any)
          .eq("id", existingCompletion.id);

        await logAutomation({
          eventType: "survey_task",
          status: reversedMoney ? "success" : "warning",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversionId,
          message: reversedMoney
            ? `Survey task reward reversed: $${reverseAmount.toFixed(2)}`
            : "Survey task chargeback for a completion that was never credited: marked reversed, nothing debited",
          context: { surveyTaskId, transactionKey, fixedRewardAmount, providerRevenueUsd },
        });
      }
    }

    // Update conversion status to indicate reversal
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "reversed", reject_reason: "reversal", processed_at: new Date().toISOString() })
      .eq("id", conversionId);

    return { ok: true, status: "credited", reason: "reversal_processed", conversionId };
  }

  // Insert survey task completion (unique on network + provider_transaction_id)
  const { data: completion, error: completionError } = await db
    .from("survey_task_completions")
    .insert({
      user_id: userId,
      survey_task_id: surveyTaskId,
      network: surveyTask.network,
      token: parsed.providerUserRef,
      provider_transaction_id: transactionKey,
      provider_revenue_usd: providerRevenueUsd,
      reward_paid: fixedRewardAmount,
      status: "completed",
      completed_at: new Date().toISOString(),
    } as any)
    .select("id")
    .maybeSingle();

  if (completionError) {
    // Likely duplicate on (network, provider_transaction_id)
    await logAutomation({
      eventType: "survey_task",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Duplicate survey task completion rejected",
      context: { surveyTaskId, transactionKey },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", conversionId };
  }

  if (!completion) {
    await logAutomation({
      eventType: "survey_task",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Failed to insert survey task completion",
      context: { surveyTaskId, transactionKey },
    });
    return { ok: false, status: "rejected", reason: "completion_insert_failed" };
  }

  // Credit fixed reward to user wallet, exactly once: the reference id is derived from the
  // transaction key (md5('cpx:survey_task:' || transactionKey)::uuid), so a repeat of the same
  // postback returns duplicate = true, which is success. (wallet_transactions is the only wallet table;
  // user_transactions does not exist in production.)
  let creditFailure: string | null = null;
  try {
    await walletApply({
      userId,
      amount: Number(fixedRewardAmount),
      source: "task",
      kind: "earned",
      description: `Survey task completed: ${surveyTask.title}`,
      referenceId: deterministicReferenceId("cpx", "survey_task", transactionKey),
    });
  } catch (err) {
    creditFailure = err instanceof Error ? err.message : String(err);
  }

  if (creditFailure) {
    // Undo what this attempt wrote so a retry from the network can pay it: the completion row
    // (otherwise the retry only sees "duplicate") ...
    const { error: undoError } = await db.from("survey_task_completions").delete().eq("id", completion.id);
    // ... and the conversion row, which the generic duplicate check in processQuestTokenPostback
    // matches on provider_transaction_id BEFORE this function runs. It is kept as an audit record
    // but moved off the transaction id (deleting it would cascade to quest_network_completions).
    const { error: conversionUndoError } = await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({
        status: "rejected",
        reject_reason: "credit_failed",
        provider_transaction_id: `${transactionKey}#credit_failed:${conversionId}`,
        processed_at: new Date().toISOString(),
      })
      .eq("id", conversionId);
    await logAutomation({
      eventType: "survey_task",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: `Failed to credit survey task reward: ${creditFailure}`,
      context: {
        surveyTaskId,
        fixedRewardAmount,
        completionRemoved: !undoError,
        conversionReleased: !conversionUndoError,
      },
    });
    return { ok: false, status: "rejected", reason: "credit_failed" };
  }

  // Update conversion status to "credited" with reward_amount
  await supabaseAdmin
    .from("sdk_offerwall_conversions")
    .update({ 
      status: "credited", 
      reward_amount: fixedRewardAmount,
      processed_at: new Date().toISOString() 
    })
    .eq("id", conversionId);

  await logAutomation({
    eventType: "survey_task",
    status: "success",
    source: provider.slug,
    providerId: provider.id,
    userId,
    referenceId: conversionId,
    message: `Survey task completed: ${surveyTask.title}`,
    context: { 
      surveyTaskId, 
      fixedRewardAmount, 
      providerRevenueUsd, 
      transactionKey,
      margin: fixedRewardAmount - providerRevenueUsd, // Revenue - reward = platform margin
    },
  });

  return { ok: true, status: "credited", reward: fixedRewardAmount, conversionId };
}

/**
 * Process a postback where the user ref is a quest token (starts with "q_").
 * Quest tokens are generated by openQuestNetworkImpl and allow users to complete
 * offers inside network quests without crediting their wallet. The conversion
 * status is set to "quest_absorbed" and counts toward quest progress if the
 * payout is >= min_qualifying_usd.
 */
async function processQuestTokenPostback(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  parsed: { providerTransactionId: string; providerUserRef: string; providerOfferId?: string; currencyAmount: number; raw: JsonObject },
  auth: { ok: boolean; reason?: string; signatureValid: boolean | null },
  currencyAmount: number,
): Promise<PostbackResult> {
  const token = parsed.providerUserRef;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as unknown as { from: (t: string) => any };

  // Look up the token - could be quest or survey task
  const { data: tokenData } = await db
    .from("quest_network_tokens")
    .select("*, quest_sessions(id, user_id, quest_key, status)")
    .eq("token", token)
    .maybeSingle();

  if (!tokenData) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      message: "Invalid quest/survey token",
      context: { token, params: req.params as JsonObject },
    });
    return { ok: false, status: "rejected", reason: "invalid_quest_token" };
  }

  // Determine token type: survey_task or quest
  const isSurveyTask = tokenData.kind === "survey_task" && tokenData.survey_task_id;
  
  // For survey tasks, we don't have a quest_sessions join
  let userId: string;
  let session: { id: string; user_id: string; quest_key: string; status: string } | null = null;
  
  if (isSurveyTask) {
    // Survey task token - get user_id directly from token
    userId = tokenData.user_id;
  } else {
    // Quest token - get user_id from session
    if (!tokenData.quest_sessions) {
      await logAutomation({
        eventType: "sdk_postback",
        status: "error",
        source: provider.slug,
        providerId: provider.id,
        message: "Quest token missing session",
        context: { token, params: req.params as JsonObject },
      });
      return { ok: false, status: "rejected", reason: "invalid_quest_token" };
    }
    session = tokenData.quest_sessions;
    userId = session.user_id;
  }

  // Verify token provider matches postback provider
  if (tokenData.provider_id !== provider.id) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      message: isSurveyTask ? "Survey task token provider mismatch" : "Quest token provider mismatch",
      context: { 
        token, 
        tokenProviderId: tokenData.provider_id, 
        postbackProviderId: provider.id,
        params: req.params as JsonObject 
      },
    });
    return { ok: false, status: "rejected", reason: "invalid_quest_token" };
  }

  // For quest tokens: verify session is still started
  if (!isSurveyTask && session) {
    if (session.status !== "started") {
      await logAutomation({
        eventType: "sdk_postback",
        status: "warning",
        source: provider.slug,
        providerId: provider.id,
        userId,
        message: `Quest session no longer active: ${session.status}`,
        context: { token, sessionId: session.id, params: req.params as JsonObject },
      });
      return { ok: false, status: "rejected", reason: "quest_session_closed" };
    }
  }

  const expiresAt = new Date(tokenData.expires_at);
  if (expiresAt < new Date()) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      message: "Expired quest token",
      context: { token, expiresAt: tokenData.expires_at, params: req.params as JsonObject },
    });
    return { ok: false, status: "rejected", reason: "invalid_quest_token" };
  }

  // Verify auth (same as normal postback flow)
  if (!auth.ok) {
    return recordRejection(provider, req, {
      transactionId: parsed.providerTransactionId,
      userRef: parsed.providerUserRef,
      userId,
      currencyAmount,
      reason: auth.reason ?? "unauthorized",
      signatureValid: auth.signatureValid ?? false,
      status: "rejected",
    });
  }

  if (!parsed.providerTransactionId) {
    return recordRejection(provider, req, {
      transactionId: "",
      userRef: parsed.providerUserRef,
      userId,
      currencyAmount,
      reason: "missing_transaction_id",
      signatureValid: auth.signatureValid ?? null,
      status: "rejected",
    });
  }

  // --- Duplicate protection (same logic as normal flow) -----------------
  const windowStart = new Date(
    Date.now() - Math.max(1, provider.dedupe_window_hours) * 3600 * 1000,
  ).toISOString();
  let dupeQuery = supabaseAdmin
    .from("sdk_offerwall_conversions")
    .select("id, status")
    .eq("provider_id", provider.id)
    .gte("received_at", windowStart);
  if (provider.dedupe_strategy === "payload_hash") {
    const hash = createHash("sha256").update(JSON.stringify(req.params)).digest("hex").slice(0, 32);
    dupeQuery = dupeQuery.eq("provider_transaction_id", `${parsed.providerTransactionId}#${hash}`);
  } else {
    dupeQuery = dupeQuery.eq("provider_transaction_id", parsed.providerTransactionId);
    if (provider.dedupe_strategy === "transaction_id_and_user") {
      dupeQuery = dupeQuery.eq("user_id", userId);
    }
  }
  const existing = await dupeQuery.maybeSingle();
  if (existing.data) {
    // Update conversion to duplicate status
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "duplicate", reject_reason: "duplicate", processed_at: new Date().toISOString() })
      .eq("id", conversion.id);
    
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: existing.data.id,
      message: "Duplicate quest conversion ignored",
      context: { transactionId: parsed.providerTransactionId },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", conversionId: existing.data.id };
  }

  const transactionKey =
    provider.dedupe_strategy === "payload_hash"
      ? `${parsed.providerTransactionId}#${createHash("sha256").update(JSON.stringify(req.params)).digest("hex").slice(0, 32)}`
      : parsed.providerTransactionId;

  // Insert conversion with status "quest_absorbed" (no wallet credit)
  const { data: conversion, error: insertError } = await supabaseAdmin
    .from("sdk_offerwall_conversions")
    .insert({
      provider_id: provider.id,
      user_id: userId,
      provider_transaction_id: transactionKey,
      provider_user_ref: parsed.providerUserRef,
      provider_offer_id: parsed.providerOfferId ?? null,
      currency_amount: currencyAmount,
      reward_amount: 0, // Never credited to wallet
      status: "quest_absorbed",
      signature_valid: auth.signatureValid,
      source_ip: req.sourceIp,
      raw_payload: req.params as never,
      processed_at: new Date().toISOString(),
    })
    .select("id")
    .maybeSingle();

  if (insertError || !conversion) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: isSurveyTask ? "Duplicate survey task conversion rejected by unique constraint" : "Duplicate quest conversion rejected by unique constraint",
      context: { transactionId: transactionKey },
    });
    return { ok: true, status: "duplicate", reason: "duplicate" };
  }

  // ========== SURVEY TASK BRANCH ==========
  if (isSurveyTask) {
    return await processSurveyTaskPostback(
      provider,
      req,
      parsed,
      userId,
      tokenData.survey_task_id,
      conversion.id,
      currencyAmount,
      transactionKey,
    );
  }

  // ========== QUEST BRANCH (original logic) ==========
  if (!session) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: "Quest token missing session data",
      context: { token, params: req.params as JsonObject },
    });
    return { ok: false, status: "rejected", reason: "invalid_quest_token" };
  }

  // Get quest to check min_qualifying_usd, step rewards, and credit_offer_reward flag
  const { data: quest } = await db
    .from("quests")
    .select("*")
    .eq("key", session.quest_key)
    .maybeSingle();

  if (!quest) {
    // Quest not found - fallback to normal wallet credit to avoid user losing reward
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: "Quest not found - falling back to normal wallet credit",
      context: { questKey: session.quest_key, sessionId: session.id, reason: "quest_not_found" },
    });
    
    // Update conversion status to credited and process normal wallet credit
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "pending" })
      .eq("id", conversion.id);
    
    // Fall through to normal credit logic below
    return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
  }

  const normalizedQuest = normalizeQuest(quest);
  const shouldCreditWallet = quest.credit_offer_reward === true;

  // Log the quest conversion with credit_offer_reward status
  await logAutomation({
    eventType: "sdk_postback",
    status: "success",
    source: provider.slug,
    providerId: provider.id,
    userId,
    referenceId: conversion.id,
    message: shouldCreditWallet 
      ? `Quest conversion: tracking progress + crediting wallet (credit_offer_reward=true)`
      : `Quest conversion: tracking progress only (credit_offer_reward=false)`,
    context: { 
      currencyAmount, 
      transactionId: transactionKey, 
      questKey: session.quest_key,
      sessionId: session.id,
      creditWallet: shouldCreditWallet,
    },
  });

  // Convert to USD
  const usd = convertSdkCurrency(provider, currencyAmount);

  // ========== CRITICAL: Wrap all quest processing in try/catch ==========
  // If ANY error occurs after marking conversion as quest_absorbed, we must
  // fall back to normal wallet credit to avoid losing the user's reward.
  try {
    return await processQuestLogic();
  } catch (error) {
    // Quest processing failed - fallback to normal wallet credit
    const errorMessage = error instanceof Error ? error.message : String(error);
    
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Quest processing failed - falling back to normal wallet credit: ${errorMessage}`,
      context: { 
        questKey: session.quest_key, 
        sessionId: session.id, 
        error: errorMessage,
        stack: error instanceof Error ? error.stack : undefined,
      },
    });
    
    // Update conversion status back to pending so it goes through normal pipeline
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "pending", reject_reason: null })
      .eq("id", conversion.id);
    
    // Credit through normal reward pipeline
    return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
  }

  // Network quest: this offer does not move the quest forward. With "also give the offer reward" ON the
  // user is still paid for it; otherwise it stays absorbed by the quest.
  async function notCounted(): Promise<PostbackResult> {
    if (!shouldCreditWallet) {
      return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
    }
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "pending", reject_reason: null })
      .eq("id", conversion.id);
    return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
  }

  // Inner function containing all quest processing logic
  async function processQuestLogic() {
  // ========== BRANCH: Feed Quest vs Network Quest ==========
  if (tokenData.kind === "feed") {
    // FEED QUEST: Steps are sequential, tracked by step_index
    // No min_qualifying_usd check for feed quests
    
    // ===== CAMPAIGN ID VERIFICATION =====
    // BitcoTasks: No campaign_id in postbacks, validate offer_type instead
    if (provider.slug === "bitcotasks") {
      const { FEED_KIND_OFFER_TYPES } = await import("../sdk-offerwall/adapters/bitcotasks.server");
      const offerType = String(parsed.raw?.offer_type ?? "").toLowerCase();
      const feedKind = normalizedQuest.feed_kind;
      const allowedTypes = feedKind ? FEED_KIND_OFFER_TYPES[feedKind] ?? [] : [];
      
      if (!offerType || !allowedTypes.includes(offerType as never)) {
        // Update conversion with reject_reason
        await supabaseAdmin
          .from("sdk_offerwall_conversions")
          .update({ status: "quest_absorbed", reject_reason: "offer_type_mismatch", processed_at: new Date().toISOString() })
          .eq("id", conversion.id);
        
        await logAutomation({
          eventType: "quest_automation",
          status: "error",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversion.id,
          message: `BitcoTasks offer_type mismatch: expected one of [${allowedTypes.join(", ")}], got "${offerType}"`,
          context: { questKey: session.quest_key, stepIndex: tokenData.step_index, feedKind, offerType },
        });
        return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
      }
    }
    // Other providers: verify campaign_id if provided (skip for name-based providers like Offerwall.me)
    else if (parsed.providerOfferId && tokenData.campaign_id && provider.slug !== "offerwallme") {
      if (parsed.providerOfferId !== tokenData.campaign_id) {
        // Update conversion with reject_reason
        await supabaseAdmin
          .from("sdk_offerwall_conversions")
          .update({ status: "quest_absorbed", reject_reason: "campaign_id_mismatch", processed_at: new Date().toISOString() })
          .eq("id", conversion.id);
        
        await logAutomation({
          eventType: "quest_automation",
          status: "error",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversion.id,
          message: `Campaign ID mismatch: expected ${tokenData.campaign_id}, got ${parsed.providerOfferId}`,
          context: { questKey: session.quest_key, stepIndex: tokenData.step_index },
        });
        return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
      }
    }
    // If postback carries no campaign_id, rely on token alone (allowed)

    // Insert completion for this step
    let completionError: any = null;
    try {
      const { error } = await db
        .from("quest_network_completions")
        .insert({
          session_id: session.id,
          provider_id: provider.id,
          conversion_id: conversion.id,
          step_index: tokenData.step_index,
          kind: "feed",
          amount_usd: usd,
        });

      if (error) {
        if (error.code === "23505") {
          // Duplicate step completion (idempotent)
          await logAutomation({
            eventType: "quest_automation",
            status: "info",
            source: provider.slug,
            providerId: provider.id,
            userId,
            referenceId: conversion.id,
            message: `Step ${tokenData.step_index} already completed (duplicate postback)`,
            context: { questKey: session.quest_key, stepIndex: tokenData.step_index, sessionId: session.id },
          });
          return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
        }
        completionError = error;
      }
    } catch (error) {
      completionError = error;
    }

    if (completionError) {
      // Quest progress write failed - fallback to normal wallet credit
      await logAutomation({
        eventType: "quest_automation",
        status: "error",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversion.id,
        message: `Failed to record quest completion - falling back to normal wallet credit: ${completionError instanceof Error ? completionError.message : "unknown"}`,
        context: { questKey: session.quest_key, stepIndex: tokenData.step_index, sessionId: session.id, reason: "quest_write_failed" },
      });
      
      // Update conversion status to pending and credit through normal pipeline
      await supabaseAdmin
        .from("sdk_offerwall_conversions")
        .update({ status: "pending" })
        .eq("id", conversion.id);
      
      return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
    }

    await logAutomation({
      eventType: "quest_automation",
      status: "success",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Feed quest step ${tokenData.step_index} completed: ${provider.name}`,
      context: { questKey: session.quest_key, usd, stepIndex: tokenData.step_index },
    });

    // Credit step reward
    const stepRewardAmount = normalizedQuest.step_rewards?.[tokenData.step_index - 1] ?? normalizedQuest.step_reward ?? 0;
    if (stepRewardAmount > 0) {
      try {
        const { creditStepReward } = await import("../quests.server");
        const credited = await creditStepReward(
          userId,
          session.id,
          session.quest_key,
          normalizedQuest.label,
          tokenData.step_index,
          stepRewardAmount,
        );
        
        if (credited > 0) {
          await logAutomation({
            eventType: "quest_automation",
            status: "success",
            source: provider.slug,
            providerId: provider.id,
            userId,
            referenceId: conversion.id,
            message: `Step ${tokenData.step_index} reward credited: $${credited.toFixed(2)}`,
            context: { questKey: session.quest_key, stepIndex: tokenData.step_index, amount: credited },
          });
        }
      } catch (error) {
        await logAutomation({
          eventType: "quest_automation",
          status: "error",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversion.id,
          message: `Failed to credit step reward: ${error instanceof Error ? error.message : "unknown"}`,
          context: { questKey: session.quest_key, stepIndex: tokenData.step_index },
        });
      }
    }

    // Check if all steps completed
    const { data: allCompletions } = await db
      .from("quest_network_completions")
      .select("step_index")
      .eq("session_id", session.id)
      .eq("kind", "feed");

    const completedSteps = (allCompletions || []).length;
    const requiredSteps = Number(normalizedQuest.steps_count ?? 10);

    if (completedSteps >= requiredSteps) {
      // Quest complete! Credit final bonus
      const { data: sessionUpdate } = await db
        .from("quest_sessions")
        .update({ status: "verified", verified_at: new Date().toISOString() })
        .eq("id", session.id)
        .eq("status", "started")
        .select("status")
        .maybeSingle();

      if (sessionUpdate?.status === "verified") {
        try {
          const { finishQuestSession, getUserCountryForReward, resolveQuestReward } = await import("../quests.server");
          const userCountry = await getUserCountryForReward(userId);
          const completionBonus = resolveQuestReward(normalizedQuest, userCountry);
          await finishQuestSession(userId, session.id, completionBonus, `Feed Quest: ${normalizedQuest.label}`);
          
          await logAutomation({
            eventType: "quest_automation",
            status: "success",
            source: provider.slug,
            providerId: provider.id,
            userId,
            referenceId: conversion.id,
            message: `Feed quest completed: ${normalizedQuest.label}`,
            context: { questKey: session.quest_key, completedSteps, requiredSteps },
          });
        } catch (error) {
          await logAutomation({
            eventType: "quest_automation",
            status: "error",
            source: provider.slug,
            providerId: provider.id,
            userId,
            referenceId: conversion.id,
            message: `Failed to finish quest: ${error instanceof Error ? error.message : "unknown"}`,
            context: { questKey: session.quest_key },
          });
        }
      }
    }

    // If credit_offer_reward is true, ALSO credit normal wallet reward
    if (shouldCreditWallet) {
      await logAutomation({
        eventType: "quest_automation",
        status: "info",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversion.id,
        message: `Crediting normal wallet reward (credit_offer_reward=true)`,
        context: { questKey: session.quest_key, sessionId: session.id, reason: "credit_offer_reward_enabled" },
      });
      
      // Update conversion status to pending and credit through normal pipeline
      await supabaseAdmin
        .from("sdk_offerwall_conversions")
        .update({ status: "pending" })
        .eq("id", conversion.id);
      
      return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
    }

    return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
  }

  // ========== NETWORK QUEST (original logic) ==========
  const minQualifyingUsd = Number(normalizedQuest.min_qualifying_usd ?? 0.01);

  // BitcoTasks: Only offer_type === 'offer' counts for network quests
  if (provider.slug === "bitcotasks") {
    const offerType = String(parsed.raw?.offer_type ?? "").toLowerCase();
    if (offerType !== "offer") {
      // Update conversion with reject_reason  
      await supabaseAdmin
        .from("sdk_offerwall_conversions")
        .update({ status: "quest_absorbed", reject_reason: "offer_type_not_offer", processed_at: new Date().toISOString() })
        .eq("id", conversion.id);
      
      await logAutomation({
        eventType: "quest_automation",
        status: "info",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversion.id,
        message: `BitcoTasks offer_type "${offerType}" does not count for network quest (only "offer" counts)`,
        context: { questKey: session.quest_key, offerType },
      });
      return await notCounted();
    }
  }

  if (usd < minQualifyingUsd) {
    // Update conversion with reject_reason
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "quest_absorbed", reject_reason: "below_minimum", processed_at: new Date().toISOString() })
      .eq("id", conversion.id);
    
    await logAutomation({
      eventType: "quest_automation",
      status: "info",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Quest conversion below minimum: $${usd.toFixed(2)} < $${minQualifyingUsd.toFixed(2)}`,
      context: { questKey: session.quest_key },
    });
    return await notCounted();
  }

  // Record the completion with an atomic step_index + per-provider provider_seq (with retry).
  // quests.max_per_network: NULL/1 = each provider counts once, N = up to N times per session.
  const { insertNetworkCompletion, effectiveMaxPerProvider } = await import("../quests/network-completion.server");
  const maxPerProvider = effectiveMaxPerProvider(normalizedQuest.max_per_network);
  const completionResult = await insertNetworkCompletion(db, {
    sessionId: session.id,
    providerId: provider.id,
    conversionId: conversion.id,
    usd,
    maxPerProvider,
  });
  if (completionResult.status === "provider_limit") {
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "quest_absorbed", reject_reason: "provider_limit", processed_at: new Date().toISOString() })
      .eq("id", conversion.id);
    await logAutomation({
      eventType: "quest_automation",
      status: "info",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Provider limit reached for this quest session (${completionResult.maxPerProvider} per provider)`,
      context: { questKey: session.quest_key, sessionId: session.id, maxPerProvider: completionResult.maxPerProvider },
    });
    return await notCounted();
  }
  const completionInserted = completionResult.status === "inserted";
  const stepIndex = completionResult.status === "inserted" ? completionResult.stepIndex : 0;
  const lastCompletionError = completionResult.status === "failed" ? completionResult.error : null;
  if (!completionInserted) {
    // Quest progress write failed after retries - fallback to normal wallet credit
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Failed to insert network completion after retries - falling back to normal wallet credit: ${lastCompletionError?.message ?? "unknown"}`,
      context: { questKey: session.quest_key, sessionId: session.id, reason: "quest_write_failed" },
    });
    
    // Update conversion status to pending and credit through normal pipeline
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "pending" })
      .eq("id", conversion.id);
    
    return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
  }

  await logAutomation({
    eventType: "quest_automation",
    status: "success",
    source: provider.slug,
    providerId: provider.id,
    userId,
    referenceId: conversion.id,
    message: `Quest network completion recorded: ${provider.name} (step ${stepIndex})`,
    context: { questKey: session.quest_key, usd, stepIndex },
  });

  // Update current_step on quest_sessions to reflect network progress
  // Count all network completions for this session (handles idempotent postbacks)
  const { data: networkCompletions } = await db
    .from("quest_network_completions")
    .select("id")
    .eq("session_id", session.id)
    .eq("kind", "network");
  
  const networkStepCount = (networkCompletions || []).length;
  
  await db
    .from("quest_sessions")
    .update({ current_step: networkStepCount })
    .eq("id", session.id);

  // Credit step reward
  const stepRewardAmount = normalizedQuest.step_rewards?.[stepIndex - 1] ?? normalizedQuest.step_reward ?? 0;
  if (stepRewardAmount > 0) {
    try {
      const { creditStepReward } = await import("../quests.server");
      const credited = await creditStepReward(
        userId,
        session.id,
        session.quest_key,
        normalizedQuest.label,
        stepIndex,
        stepRewardAmount,
      );
      
      if (credited > 0) {
        await logAutomation({
          eventType: "quest_automation",
          status: "success",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversion.id,
          message: `Step ${stepIndex} reward credited: $${credited.toFixed(2)}`,
          context: { questKey: session.quest_key, stepIndex, amount: credited },
        });
      }
    } catch (error) {
      await logAutomation({
        eventType: "quest_automation",
        status: "error",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversion.id,
        message: `Failed to credit step reward: ${error instanceof Error ? error.message : "unknown"}`,
        context: { questKey: session.quest_key, stepIndex },
      });
    }
  }

  // Count distinct completions to check if quest is complete
  const { data: allCompletions } = await db
    .from("quest_network_completions")
    .select("provider_id")
    .eq("session_id", session.id)
    .eq("kind", "network");

  // Each completion counts (a provider may count up to max_per_network times). With the default
  // limit of 1 this equals the number of distinct providers, as before.
  const distinctCount = (allCompletions || []).length;
  const requiredCount = Number(normalizedQuest.required_count ?? 3);

  if (distinctCount >= requiredCount) {
    // Quest complete! Mark session as verified and credit final bonus
    const { data: sessionUpdate } = await db
      .from("quest_sessions")
      .update({ status: "verified", verified_at: new Date().toISOString() })
      .eq("id", session.id)
      .eq("status", "started")
      .select("status")
      .maybeSingle();

    // Only credit if we actually updated the session (prevents double-credit)
    if (sessionUpdate?.status === "verified") {
      await logAutomation({
        eventType: "quest_automation",
        status: "success",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversion.id,
        message: `Network quest ${session.quest_key} completed: ${distinctCount}/${requiredCount}`,
        context: { questKey: session.quest_key, sessionId: session.id },
      });

      const { finishQuestSession, getUserCountryForReward, resolveQuestReward } = await import("../quests.server");
      const userCountry = await getUserCountryForReward(userId);
      const resolvedReward = resolveQuestReward(normalizedQuest, userCountry);
      await finishQuestSession(
        userId,
        session.id,
        resolvedReward,
        `Network Quest: ${normalizedQuest.label}`,
      );
    }
  } else {
    await logAutomation({
      eventType: "quest_automation",
      status: "info",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Quest progress: ${distinctCount}/${requiredCount} networks completed`,
      context: { questKey: session.quest_key, sessionId: session.id },
    });
  }

  // If credit_offer_reward is true, ALSO credit normal wallet reward
  if (shouldCreditWallet) {
    await logAutomation({
      eventType: "quest_automation",
      status: "info",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversion.id,
      message: `Crediting normal wallet reward (credit_offer_reward=true)`,
      context: { questKey: session.quest_key, sessionId: session.id, reason: "credit_offer_reward_enabled" },
    });
    
    // Update conversion status to pending and credit through normal pipeline
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ status: "pending" })
      .eq("id", conversion.id);
    
    return await creditNormalReward(provider, req, parsed, auth, userId, conversion.id, currencyAmount);
  }

  return { ok: true, status: "credited", reason: "quest_absorbed", conversionId: conversion.id };
  } // End of processQuestLogic inner function
}

/**
 * Process survey quest progress after a successful wallet credit.
 * 
 * Maps provider conversions to survey networks and tracks progress via
 * quest_step_credits with metadata storing survey_network + survey_id for deduplication.
 * 
 * A survey can only count once per user per quest session, even if the
 * same postback arrives multiple times.
 */
async function processSurveyQuestProgress(params: {
  userId: string;
  conversionId: string;
  provider: SdkOfferwallProvider;
  transactionId: string;
  offerId?: string;
  rewardUsd: number;
  raw?: Record<string, unknown>;
}): Promise<void> {
  const { userId, conversionId, provider, transactionId, offerId, rewardUsd } = params;

  // Map provider slug to survey network
  const surveyNetwork = mapProviderToSurveyNetwork(provider.slug);
  if (!surveyNetwork) {
    // Not a survey provider, skip
    return;
  }

  // TimeWall also posts tasks, clicks, streaks and screen-outs: those are not surveys.
  const { countsAsSurveyCompletion, surveyDedupId } = await import("../quests/survey-count");
  const fromSurveyPlacement =
    provider.slug === "timewall" &&
    (await import("../sdk-offerwall/adapters/timewall.server")).isSurveyPlacementPostback(params.raw ?? {});
  if (!countsAsSurveyCompletion(provider.slug, params.raw, fromSurveyPlacement)) return;

  const surveyId = surveyDedupId(provider.slug, offerId, transactionId);
  if (!surveyId) {
    await logAutomation({
      eventType: "quest_automation",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Survey quest: missing survey ID (offer_id or transaction_id)",
    });
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as unknown as { from: (t: string) => any };

  // Find active survey quest sessions for this user
  // Note: quest_sessions has quest_type column, no foreign key to quests table
  const { data: sessions, error: sessionsError } = await db
    .from("quest_sessions")
    .select("id, quest_key, quest_type")
    .eq("user_id", userId)
    .eq("status", "started")
    .eq("quest_type", "survey");

  if (sessionsError) {
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: `Survey quest: failed to fetch sessions: ${sessionsError.message}`,
      context: { error: sessionsError },
    });
    return;
  }

  if (!sessions || sessions.length === 0) {
    // No active survey quests
    return;
  }

  // Fetch quest details for the session quest_keys
  const questKeys = sessions.map(s => s.quest_key);
  const { data: quests, error: questsError } = await db
    .from("quests")
    .select("key, quest_type, label, required_surveys, step_reward, step_rewards, reward_amount, tier1_countries, tier1_reward_amount, allowed_networks, min_payout_usd")
    .in("key", questKeys);

  if (questsError) {
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: `Survey quest: failed to fetch quests: ${questsError.message}`,
      context: { error: questsError, questKeys },
    });
    return;
  }

  if (!quests || quests.length === 0) {
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: conversionId,
      message: "Survey quest: no quests found for active sessions",
      context: { questKeys },
    });
    return;
  }

  // Build quest lookup map
  const questMap = new Map(quests.map(q => [q.key, q]));

  for (const session of sessions) {
    const quest = questMap.get(session.quest_key);
    if (!quest) {
      await logAutomation({
        eventType: "quest_automation",
        status: "error",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversionId,
        message: `Survey quest: quest not found for session`,
        context: { questKey: session.quest_key, sessionId: session.id },
      });
      continue;
    }

    // Check if this network is allowed for this quest
    const allowedNetworks = Array.isArray(quest.allowed_networks) ? quest.allowed_networks : [];
    if (!allowedNetworks.includes(surveyNetwork)) {
      continue;
    }

    // Check if payout meets minimum
    const minPayoutUsd = Number(quest.min_payout_usd ?? 0);
    if (rewardUsd < minPayoutUsd) {
      await logAutomation({
        eventType: "quest_automation",
        status: "info",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversionId,
        message: `Survey quest: payout $${rewardUsd.toFixed(2)} below minimum $${minPayoutUsd.toFixed(2)}`,
        context: { questKey: session.quest_key, surveyNetwork, surveyId },
      });
      continue;
    }

    // Check if this survey was already completed in this session (deduplication)
    const { data: existingCredit } = await db
      .from("quest_step_credits")
      .select("id")
      .eq("session_id", session.id)
      .contains("metadata", { survey_network: surveyNetwork, survey_id: surveyId })
      .maybeSingle();

    if (existingCredit) {
      await logAutomation({
        eventType: "quest_automation",
        status: "info",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversionId,
        message: "Survey already completed for this quest session",
        context: { questKey: session.quest_key, surveyNetwork, surveyId },
      });
      continue;
    }

    // Count existing survey completions for this session
    const { data: existingSteps, error: countError } = await db
      .from("quest_step_credits")
      .select("step_index")
      .eq("session_id", session.id)
      .order("step_index", { ascending: false })
      .limit(1);

    if (countError) throw countError;

    const nextStepIndex = existingSteps?.[0]?.step_index ? existingSteps[0].step_index + 1 : 1;
    const requiredSurveys = Number(quest.required_surveys ?? 5);

    // Check if already at max surveys
    if (nextStepIndex > requiredSurveys) {
      await logAutomation({
        eventType: "quest_automation",
        status: "info",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversionId,
        message: `Survey quest already complete: ${nextStepIndex - 1}/${requiredSurveys}`,
        context: { questKey: session.quest_key, sessionId: session.id },
      });
      continue;
    }

    // Credit step reward with metadata for deduplication
    // Support custom per-survey rewards (step_rewards[i]) with fallback to step_reward
    const stepRewards = Array.isArray(quest.step_rewards) ? quest.step_rewards : [];
    const stepRewardAmount = stepRewards[nextStepIndex - 1] ?? Number(quest.step_reward ?? 0);
    
    const { creditStepReward } = await import("../quests.server");
    
    try {
      const credited = await creditStepReward(
        userId,
        session.id,
        session.quest_key,
        quest.label,
        nextStepIndex,
        stepRewardAmount,
        {
          survey_network: surveyNetwork,
          survey_id: surveyId,
          conversion_id: conversionId,
        },
      );

      if (credited >= 0) {
        await logAutomation({
          eventType: "quest_automation",
          status: "success",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversionId,
          message: stepRewardAmount > 0 
            ? `Survey quest step ${nextStepIndex}/${requiredSurveys} completed, credited $${credited.toFixed(2)}`
            : `Survey quest step ${nextStepIndex}/${requiredSurveys} completed`,
          context: { questKey: session.quest_key, surveyNetwork, surveyId, stepIndex: nextStepIndex },
        });
      }
    } catch (error) {
      await logAutomation({
        eventType: "quest_automation",
        status: "error",
        source: provider.slug,
        providerId: provider.id,
        userId,
        referenceId: conversionId,
        message: `Failed to credit survey step reward: ${error instanceof Error ? error.message : "unknown"}`,
        context: { questKey: session.quest_key, surveyNetwork, surveyId },
      });
      continue;
    }

    // Check if quest is now complete
    if (nextStepIndex >= requiredSurveys) {
      const { data: sessionUpdate } = await db
        .from("quest_sessions")
        .update({ status: "verified", verified_at: new Date().toISOString() })
        .eq("id", session.id)
        .eq("status", "started")
        .select("status")
        .maybeSingle();

      if (sessionUpdate?.status === "verified") {
        const { finishQuestSession, getUserCountryForReward, resolveQuestReward } = await import("../quests.server");
        const userCountry = await getUserCountryForReward(userId);
        const resolvedReward = resolveQuestReward(quest, userCountry);
        await finishQuestSession(
          userId,
          session.id,
          resolvedReward,
          `Survey Quest: ${quest.label}`,
        );

        await logAutomation({
          eventType: "quest_automation",
          status: "success",
          source: provider.slug,
          providerId: provider.id,
          userId,
          referenceId: conversionId,
          message: `Survey quest completed: ${quest.label} (${requiredSurveys}/${requiredSurveys}), final bonus $${resolvedReward.toFixed(2)}`,
          context: { questKey: session.quest_key, sessionId: session.id, finalBonus: resolvedReward },
        });
      }
    }
  }
}

/**
 * Map provider slug to survey network identifier.
 * Returns null if provider is not a survey provider.
 */
function mapProviderToSurveyNetwork(providerSlug: string): "cpxresearch" | "theoremreach" | "timewall" | null {
  switch (providerSlug) {
    case "cpxresearch":
    case "cpx-research":
    case "cpx":
      return "cpxresearch";
    case "theoremreach":
    case "theorem-reach":
    case "theorem":
      return "theoremreach";
    case "timewall":
    case "time-wall":
      return "timewall";
    default:
      return null;
  }
}

/**
 * Generic reversal / chargeback for SDK offerwall networks whose adapter sets `reversal: true`.
 *
 * Takes back exactly what the ORIGINAL credit paid (never the callback amount), once
 * (sdk_conversion_reverse). A reversal that arrives before the credit is recorded so the credit
 * can never happen. quest_absorbed conversions and survey-task tokens (st_) are NOT debited:
 * they are logged for manual review.
 *
 * NOT undone (by design, stated in the log): referral milestone bonuses already paid for the
 * original earning, and task-engine events (offerwall_earning). lifetime_earned IS reduced by the
 * debited amount; the wallet balance may go negative.
 */
async function processSdkReversal(
  provider: SdkOfferwallProvider,
  req: PostbackRequest,
  parsed: { providerTransactionId: string; providerUserRef: string; currencyAmount: number },
  auth: { ok: boolean; reason?: string; signatureValid: boolean | null },
): Promise<PostbackResult> {
  if (!auth.ok) {
    return recordRejection(provider, req, {
      transactionId: "",
      userRef: parsed.providerUserRef,
      userId: null,
      currencyAmount: parsed.currencyAmount,
      reason: auth.reason ?? "unauthorized",
      signatureValid: auth.signatureValid ?? false,
      status: "rejected",
    });
  }
  if (!parsed.providerTransactionId) {
    return recordRejection(provider, req, {
      transactionId: "",
      userRef: parsed.providerUserRef,
      userId: null,
      currencyAmount: parsed.currencyAmount,
      reason: "missing_transaction_id",
      signatureValid: auth.signatureValid ?? null,
      status: "rejected",
    });
  }

  const ref = parsed.providerUserRef;
  // Survey-task tokens: their reward is a task credit handled elsewhere. Never touch the wallet here.
  if (ref.startsWith("st_")) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      message: "Reversal for a survey-task token: no wallet debit, needs manual review",
      context: { transactionId: parsed.providerTransactionId },
    });
    return { ok: true, status: "duplicate", reason: "survey_task_reversal_manual_review" };
  }

  const userId = ref.startsWith("q_") ? null : await resolveUserId(provider, ref);

  let result: Awaited<ReturnType<typeof reverseSdkConversionRpc>>;
  try {
    result = await reverseSdkConversionRpc({
      providerId: provider.id,
      providerTransactionId: parsed.providerTransactionId,
      userId,
      description: `${provider.name} offerwall reversal`,
    });
  } catch (error) {
    await logAutomation({
      eventType: "wallet_credit",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: `Reversal failed: ${error instanceof Error ? error.message : "unknown"}`,
      context: { transactionId: parsed.providerTransactionId },
    });
    // Not acknowledged: the network can retry.
    return { ok: false, status: "rejected", reason: "reversal_failed" };
  }

  const manualReview = result.reason === "quest_absorbed_manual_review";
  await logAutomation({
    eventType: "wallet_credit",
    status: result.reversed || manualReview ? "warning" : "info",
    source: provider.slug,
    providerId: provider.id,
    userId: result.userId ?? userId,
    referenceId: result.conversionId,
    message: result.reversed
      ? result.debited > 0
        ? `Reversal applied: debited $${result.debited.toFixed(4)} (original credit)`
        : `Reversal recorded, nothing debited (${result.reason})`
      : manualReview
        ? "Reversal for a quest-absorbed conversion: no wallet debit, needs manual review"
        : `Reversal ignored: ${result.reason}`,
    context: {
      transactionId: parsed.providerTransactionId,
      reason: result.reason,
      debited: result.debited,
      callbackAmount: parsed.currencyAmount,
      note: "referral bonuses and task events from the original credit are not undone",
    },
  });

  if (result.reversed) {
    return { ok: true, status: "reversed", reason: result.reason ?? "reversed", ...(result.conversionId ? { conversionId: result.conversionId } : {}) };
  }
  // already reversed / manual review / other status: acknowledge so the network stops retrying.
  return { ok: true, status: "duplicate", reason: result.reason ?? "duplicate", ...(result.conversionId ? { conversionId: result.conversionId } : {}) };
}

/**
 * Generic, provider-agnostic postback pipeline:
 * verify caller -> parse -> dedupe -> credit wallet -> referral automation -> log.
 * Works for any configured provider; adapters may override parsing/verification.
 */
export async function processSdkPostback(req: PostbackRequest): Promise<PostbackResult> {
  const providerRes = await supabaseAdmin
    .from("sdk_offerwall_providers")
    .select("*")
    .eq("slug", req.slug)
    .maybeSingle();
  const provider = providerRes.data as unknown as SdkOfferwallProvider | null;

  if (!provider) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: req.slug,
      message: "Unknown provider slug",
      context: { params: req.params as JsonObject },
    });
    return { ok: false, status: "rejected", reason: "unknown_provider" };
  }

  if (!provider.enabled || provider.status === "disabled") {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      message: "Postback received for a disabled provider",
      context: { params: redactParams(req.params, getSdkAdapter(provider.slug)?.sensitiveParams) as JsonObject },
    });
    return { ok: false, status: "rejected", reason: "provider_disabled" };
  }

  const adapter = getSdkAdapter(provider.slug);

  const auth = adapter?.verifyPostback
    ? {
        ok: await adapter.verifyPostback(provider, {
          rawBody: req.rawBody,
          headers: req.headers,
          sourceIp: req.sourceIp,
          params: req.params,
        }),
        reason: "invalid_signature",
        signatureValid: true as boolean | null,
      }
    : verifyCaller(provider, req);

  const parsed = adapter?.parsePostback
    ? adapter.parsePostback(provider, req.params as JsonObject)
    : {
        providerTransactionId: req.params[provider.transaction_id_param] ?? "",
        providerUserRef: req.params[provider.user_id_param] ?? "",
        providerOfferId: req.params["offer_id"] ?? undefined,
        currencyAmount: Number(req.params[provider.reward_param] ?? 0),
        raw: req.params as JsonObject,
      };

  const currencyAmount = Number.isFinite(parsed.currencyAmount) ? parsed.currencyAmount : 0;
  // Safe failure summary (no secrets/hash values), computed BEFORE the params are redacted.
  const authDiagnosis =
    !auth.ok && adapter?.diagnoseFailure
      ? (() => {
          try {
            return adapter.diagnoseFailure!(provider, { sourceIp: req.sourceIp, params: req.params });
          } catch {
            return null;
          }
        })()
      : null;
  // Secrets (callback token, hashes) were used above for verification; never store or log them.
  if (adapter?.sensitiveParams?.length) {
    req = { ...req, params: redactParams(req.params, adapter.sensitiveParams) };
  }
  // Adapters with strictAuth: a failed verification is logged and rejected WITHOUT writing a
  // conversion row, so an unauthenticated caller cannot pre-register (block) a real transaction id.
  if (!auth.ok && adapter?.strictAuth) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      message: `Postback rejected: ${auth.reason ?? "unauthorized"}`,
      context: { sourceIp: req.sourceIp, ...(authDiagnosis ? { diagnosis: authDiagnosis } : {}) },
    });
    return { ok: false, status: "rejected", reason: auth.reason ?? "unauthorized" };
  }
  // ========== TEST-ONLY CALLBACK HANDLING (debug=true) ==========
  // If adapter returned testOnly flag (e.g. TheoremReach debug=true), log and return immediately.
  // This short-circuits BEFORE user resolution to avoid "user_not_found" errors for test callbacks.
  if (parsed.testOnly) {
    await supabaseAdmin.from("sdk_offerwall_conversions").insert({
      provider_id: provider.id,
      user_id: null, // No user for test callbacks
      provider_transaction_id: parsed.providerTransactionId || `test-${Date.now()}`,
      provider_user_ref: parsed.providerUserRef || null,
      provider_offer_id: parsed.providerOfferId ?? null,
      currency_amount: 0,
      reward_amount: 0,
      status: "test",
      signature_valid: auth.signatureValid ?? true,
      source_ip: req.sourceIp,
      raw_payload: req.params as never,
      processed_at: new Date().toISOString(),
    });
    
    await logAutomation({
      eventType: "sdk_postback",
      status: "info",
      source: provider.slug,
      providerId: provider.id,
      message: "Test callback received (debug=true, signature valid)",
      context: { 
        transactionId: parsed.providerTransactionId,
        userRef: parsed.providerUserRef,
        params: req.params as JsonObject 
      },
    });
    
    return { ok: true, status: "credited", reason: "test_callback" };
  }
  // ========== END TEST-ONLY HANDLING ==========
  
  // ========== REVERSAL / CHARGEBACK (adapters that set reversal: true) ==========
  if (parsed.reversal) {
    return await processSdkReversal(provider, req, parsed, auth);
  }
  // ========== NETWORK QUEST TOKEN HANDLING ==========
  // If the user ref starts with "q_" (quest) or "st_" (survey task), it's a token, not a real user ID.
  // Quest tokens let users complete offers inside quests without crediting their wallet.
  // Survey task tokens let users complete surveys for survey tasks.
  const isQuestToken = parsed.providerUserRef.startsWith("q_") || parsed.providerUserRef.startsWith("st_");
  
  if (isQuestToken) {
    return await processQuestTokenPostback(provider, req, parsed, auth, currencyAmount);
  }
  // ========== END QUEST TOKEN HANDLING ==========

  const userId = await resolveUserId(provider, parsed.providerUserRef);

  if (!auth.ok) {
    return recordRejection(provider, req, {
      transactionId: parsed.providerTransactionId,
      userRef: parsed.providerUserRef,
      userId,
      currencyAmount,
      reason: auth.reason ?? "unauthorized",
      signatureValid: auth.signatureValid ?? false,
      status: "rejected",
    });
  }

  if (!parsed.providerTransactionId) {
    return recordRejection(provider, req, {
      transactionId: "",
      userRef: parsed.providerUserRef,
      userId,
      currencyAmount,
      reason: "missing_transaction_id",
      signatureValid: auth.signatureValid ?? null,
      status: "rejected",
    });
  }

  if (!userId) {
    return recordRejection(provider, req, {
      transactionId: parsed.providerTransactionId,
      userRef: parsed.providerUserRef,
      userId: null,
      currencyAmount,
      reason: "user_not_found",
      signatureValid: auth.signatureValid ?? null,
      status: "rejected",
    });
  }

  // --- Duplicate protection -------------------------------------------------
  const windowStart = new Date(
    Date.now() - Math.max(1, provider.dedupe_window_hours) * 3600 * 1000,
  ).toISOString();
  let dupeQuery = supabaseAdmin
    .from("sdk_offerwall_conversions")
    .select("id, status")
    .eq("provider_id", provider.id)
    .gte("received_at", windowStart);
  if (provider.dedupe_strategy === "payload_hash") {
    const hash = createHash("sha256").update(JSON.stringify(req.params)).digest("hex").slice(0, 32);
    dupeQuery = dupeQuery.eq("provider_transaction_id", `${parsed.providerTransactionId}#${hash}`);
  } else {
    dupeQuery = dupeQuery.eq("provider_transaction_id", parsed.providerTransactionId);
    if (provider.dedupe_strategy === "transaction_id_and_user") {
      dupeQuery = dupeQuery.eq("user_id", userId);
    }
  }
  const existing = await dupeQuery.maybeSingle();
  if (existing.data) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: existing.data.id,
      message: "Duplicate conversion ignored",
      context: { transactionId: parsed.providerTransactionId },
    });
    return { ok: true, status: "duplicate", reason: "duplicate", conversionId: existing.data.id };
  }

  const transactionKey =
    provider.dedupe_strategy === "payload_hash"
      ? `${parsed.providerTransactionId}#${createHash("sha256").update(JSON.stringify(req.params)).digest("hex").slice(0, 32)}`
      : parsed.providerTransactionId;

  // Claim the transaction id first — the unique index makes this atomic.
  const claim = await supabaseAdmin
    .from("sdk_offerwall_conversions")
    .insert({
      provider_id: provider.id,
      user_id: userId,
      provider_transaction_id: transactionKey,
      provider_user_ref: parsed.providerUserRef,
      provider_offer_id: parsed.providerOfferId ?? null,
      currency_amount: currencyAmount,
      reward_amount: 0,
      status: "pending",
      signature_valid: auth.signatureValid,
      source_ip: req.sourceIp,
      raw_payload: req.params as never,
    })
    .select("id")
    .maybeSingle();

  if (claim.error || !claim.data) {
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: "Duplicate conversion rejected by unique constraint",
      context: { transactionId: transactionKey },
    });
    return { ok: true, status: "duplicate", reason: "duplicate" };
  }

  // --- Reward + wallet credit ----------------------------------------------
  const reward = convertSdkCurrency(provider, currencyAmount);
  // Manual-review cap (provider.extra_config.manual_review_over_usd): a conversion whose network
  // amount is above the cap is NOT rejected and NOT credited. It stays 'pending' for an admin.
  const capRaw = provider.extra_config?.["manual_review_over_usd"];
  const capUsd = typeof capRaw === "number" ? capRaw : Number(capRaw);
  const networkUsd = currencyAmount / (Number(provider.currency_per_usd) || 1);
  if (Number.isFinite(capUsd) && capUsd > 0 && networkUsd > capUsd) {
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({ reject_reason: "manual_review_amount_cap" })
      .eq("id", claim.data.id)
      .eq("status", "pending");
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: `Conversion $${networkUsd.toFixed(2)} is above the $${capUsd.toFixed(2)} cap: left pending for manual review`,
      context: { transactionId: transactionKey, networkUsd, capUsd },
    });
    return { ok: true, status: "pending", reason: "manual_review", conversionId: claim.data.id };
  }
  if (reward <= 0) {
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({
        status: "rejected",
        reject_reason: parsed.noCreditReason ?? "zero_reward",
        processed_at: new Date().toISOString(),
      })
      .eq("id", claim.data.id)
      .eq("status", "pending");
    await logAutomation({
      eventType: "sdk_postback",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: parsed.noCreditReason
        ? `Callback does not pay (${parsed.noCreditReason})`
        : "Conversion produced a zero reward",
      context: { currencyAmount },
    });
    return { ok: false, status: "rejected", reason: parsed.noCreditReason ?? "zero_reward" };
  }

  // Wallet credit + ledger row + conversion -> 'credited' commit together
  // (sdk_conversion_credit), so a conversion can never be paid without being
  // marked credited, or marked credited without being paid.
  let credit: Awaited<ReturnType<typeof creditSdkConversionRpc>>;
  try {
    credit = await creditSdkConversionRpc({
      conversionId: claim.data.id,
      reward,
      description: `${provider.name} offerwall reward`,
      allowRetry: false,
    });
  } catch (error) {
    // Nothing was credited. Mark it so the admin retry can pick it up.
    await supabaseAdmin
      .from("sdk_offerwall_conversions")
      .update({
        status: "rejected",
        reject_reason: "wallet_credit_failed",
        processed_at: new Date().toISOString(),
      })
      .eq("id", claim.data.id)
      .eq("status", "pending");
    await logAutomation({
      eventType: "wallet_credit",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: error instanceof Error ? error.message : "Wallet credit failed",
    });
    return { ok: false, status: "rejected", reason: "wallet_credit_failed" };
  }

  if (!credit.credited) {
    // Only reachable if another process (e.g. an admin retry) settled this
    // just-claimed row first. It was not paid twice.
    await logAutomation({
      eventType: "wallet_credit",
      status: "warning",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: `Conversion not credited: ${credit.reason ?? "unknown"}`,
    });
    return { ok: true, status: "duplicate", reason: credit.reason ?? "duplicate" };
  }

  await logAutomation({
    eventType: "wallet_credit",
    status: "success",
    source: provider.slug,
    providerId: provider.id,
    userId,
    referenceId: claim.data.id,
    message: `Credited $${reward.toFixed(2)} from ${provider.name}`,
    context: { currencyAmount, reward, transactionId: transactionKey },
  });

  // --- Survey quest progress tracking ----------------------------------------
  // Check if this conversion should count toward an active survey quest.
  // Survey quests track progress based on verified postbacks with network + survey_id deduplication.
  try {
    await processSurveyQuestProgress({
      userId,
      conversionId: claim.data.id,
      provider,
      transactionId: parsed.providerTransactionId,
      offerId: parsed.providerOfferId,
      rewardUsd: reward,
      // Unredacted request params: needed to tell which placement signed it.
      raw: req.params,
    });
  } catch (error) {
    // Survey quest tracking failure must never roll back the wallet credit.
    await logAutomation({
      eventType: "quest_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: error instanceof Error ? error.message : "Survey quest progress tracking failed",
    });
  }

  // --- Referral automation --------------------------------------------------
  try {
    await payReferralMilestone(userId, "earning", "Referral: friend's first earning");
    await logAutomation({
      eventType: "referral_automation",
      status: "success",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: "Referral earning milestone evaluated",
    });
  } catch (error) {
    await logAutomation({
      eventType: "referral_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      message: error instanceof Error ? error.message : "Referral automation failed",
    });
  }

  // --- Task automation (offerwall_earning) ----------------------------------
  // Fire after creditWallet succeeds. The conversion id is used as the event
  // key — the unique constraint on sdk_offerwall_conversions(provider_id,
  // provider_transaction_id) guarantees this code path is never reached twice
  // for the same postback, so the task event is inherently deduplicated.
  try {
    const { recordTaskEvent } = await import("../tasks/engine.server");
    await recordTaskEvent({
      userId,
      eventType: "offerwall_earning",
      eventKey: claim.data.id,
      quantity: reward,
      metadata: { providerId: provider.id },
      providerId: provider.id,
    });
  } catch (error) {
    // Task automation failure must never roll back the wallet credit.
    await logAutomation({
      eventType: "task_automation",
      status: "error",
      source: provider.slug,
      providerId: provider.id,
      userId,
      referenceId: claim.data.id,
      message: error instanceof Error ? error.message : "Task event recording failed",
    });
  }

  // --- Active Time Grace Period End -----------------------------------------
  // End any active grace period for active_time quests when a conversion succeeds.
  // This is best-effort and should not block the postback.
  try {
    const { endActiveTimeGraceImpl } = await import("../quests.server");
    const { data: activeQuests } = await supabaseAdmin
      .from("quests")
      .select("key")
      .eq("quest_type", "active_time")
      .eq("is_active", true);
    
    if (activeQuests && activeQuests.length > 0) {
      // Try to end grace for all active time quests
      await Promise.all(
        activeQuests.map((quest) =>
          endActiveTimeGraceImpl(userId, quest.key).catch((err) => {
            console.warn(`[active-time] Failed to end grace for ${quest.key}:`, err);
          })
        )
      );
    }
  } catch (error) {
    // Grace period end failure should not block the postback
    console.warn("[active-time] Failed to end grace periods:", error);
  }

  return { ok: true, status: "credited", reward, conversionId: claim.data.id };
}
