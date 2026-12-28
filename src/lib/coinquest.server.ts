import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logAutomation } from "@/lib/automation/logs.server";
import {
  formatMoney,
  MAX_ADS_PER_HOUR,
  MIN_SECONDS_PER_AD,
  MIN_WITHDRAWAL,
  REFERRAL_MAX_BONUS,
  REFERRAL_WINDOW_DAYS,
  STREAK_BONUS,
  STREAK_GOAL,
} from "./coinquest";
import type { Json, Tables } from "@/integrations/supabase/types";
import { buildPayoutSnapshot, payoutMethodSpec } from "./payout-methods";
import { deriveReferralProgress, REFERRAL_MILESTONE_COUNT } from "./referral-progress";
import {
  cancelWithdrawalRpc,
  releaseReferralRewardRpc,
  requestWithdrawalRpc,
  reverseExpiredReferralRpc,
  settleOfferClaimRpc,
  settleWithdrawalRpc,
  walletApply,
  WalletRpcError,
  deterministicReferenceId,
  type WalletApplyResult,
} from "./wallet/rpc.server";

/** True when a wallet RPC failed with the given machine-readable code. */
function isWalletError(error: unknown, code: string): boolean {
  return error instanceof WalletRpcError && error.code === code;
}

function code(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 7; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return `CQ${out}`;
}

async function notify(userId: string, title: string, body: string, kind = "info") {
  await supabaseAdmin.from("notifications").insert({ user_id: userId, title, body, kind });
}

export async function ensureProfileImpl(input: {
  userId: string;
  email: string | null;
  name?: string | undefined;
  phone?: string | undefined;
  referralCode?: string | undefined;
  taskReferralCode?: string | undefined;
  deviceId?: string | undefined;
  request?: any; // For getting IP address server-side
}) {
  const existing = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", input.userId)
    .maybeSingle();

  if (existing.data) {
    const patch: { name?: string; phone?: string; device_id?: string; email?: string } = {};
    if (input.name && !existing.data.name) patch.name = input.name;
    if (input.phone && !existing.data.phone) patch.phone = input.phone;
    if (input.deviceId && !existing.data.device_id) patch.device_id = input.deviceId;
    if (input.email && !existing.data.email) patch.email = input.email;
    if (Object.keys(patch).length) {
      await supabaseAdmin.from("profiles").update(patch).eq("id", input.userId);
    }
    return { ...existing.data, ...patch };
  }

  // one-account-per-device: flag rather than block, admins review
  let flagged = false;
  if (input.deviceId && input.deviceId !== "server") {
    const dupes = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("device_id", input.deviceId)
      .limit(1);
    flagged = Boolean(dupes.data?.length);
  }

  let referralCode = code();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clash = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("referral_code", referralCode)
      .maybeSingle();
    if (!clash.data) break;
    referralCode = code();
  }

  let referrerId: string | null = null;
  const referredBy = input.referralCode?.trim().toUpperCase() || null;
  if (referredBy) {
    const ref = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("referral_code", referredBy)
      .maybeSingle();
    referrerId = ref.data?.id ?? null;
  }

  const inserted = await supabaseAdmin
    .from("profiles")
    .insert({
      id: input.userId,
      name: input.name ?? "",
      email: input.email,
      phone: input.phone ?? null,
      referral_code: referralCode,
      referred_by: referrerId ? referredBy : null,
      device_id: input.deviceId ?? null,
      is_flagged: flagged,
    })
    .select("*")
    .single();

  if (inserted.error) throw new Error("Could not create your profile. Please try again.");

  if (referrerId) {
    const referral = await supabaseAdmin
      .from("referrals")
      .insert({
        referrer_id: referrerId,
        referred_id: input.userId,
        code: referredBy!,
        bonus_amount: 0,
        status: "pending",
      })
      .select("*")
      .single();
    await notify(
      referrerId,
      "New referral joined",
      "A friend signed up with your code.",
      "referral",
    );
    if (referral.data) {
      await creditReferralMilestone(referral.data.id, "signup", "Referral: friend signed up");
      const { recordTaskEvent } = await import("./tasks/engine.server");
      await recordTaskEvent({
        userId: referrerId,
        eventType: "referral",
        eventKey: referral.data.id,
      });
    }
  }

  await notify(
    input.userId,
    "Welcome to CashGPT",
    "Complete your first starter quest to earn your first $1.00.",
    "welcome",
  );

  // Process task referral signup if present
  if (input.taskReferralCode) {
    await processTaskReferralSignup({
      userId: input.userId,
      taskReferralCode: input.taskReferralCode,
      deviceId: input.deviceId,
      request: input.request,
    });
  }

  return inserted.data;
}

export async function completeOnboardingImpl(
  userId: string,
  values: { name: string; phone?: string | undefined; deviceId?: string | undefined },
) {
  const patch: { name: string; onboarded: boolean; phone?: string; device_id?: string } = {
    name: values.name,
    onboarded: true,
  };
  if (values.phone) patch.phone = values.phone;
  if (values.deviceId) patch.device_id = values.deviceId;
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .update(patch)
    .eq("id", userId)
    .select("*")
    .single();
  if (error) throw new Error("Could not save your details.");
  return data;
}

type ReferralMilestone = "signup" | "earning" | "withdrawal";

const MILESTONE_COLUMN = {
  signup: "signup_credited_at",
  earning: "earning_credited_at",
  withdrawal: "withdrawal_credited_at",
} as const;

/**
 * Records one referral milestone.
 *
 * Deliberately pays nothing: milestones are tracked individually but the reward
 * stays PENDING/LOCKED until all three are complete, at which point
 * releaseReferralReward pays the full REFERRAL_MAX_BONUS once. Idempotent — the
 * milestone timestamp column is claimed with a conditional update, so the same
 * milestone can never be recorded (or notified) twice.
 */
async function creditReferralMilestone(
  referralId: string,
  milestone: ReferralMilestone,
  description: string,
) {
  const column = MILESTONE_COLUMN[milestone];
  const referral = await supabaseAdmin
    .from("referrals")
    .select("*")
    .eq("id", referralId)
    .maybeSingle();
  if (!referral.data) return;

  if (!referral.data[column]) {
    const patch: {
      signup_credited_at?: string;
      earning_credited_at?: string;
      withdrawal_credited_at?: string;
    } = {};
    patch[column] = new Date().toISOString();

    const claimed = await supabaseAdmin
      .from("referrals")
      .update(patch)
      .eq("id", referralId)
      .is(column, null)
      .select("*");
    if (!claimed.data?.length) return; // another run already recorded it

    const progress = deriveReferralProgress(claimed.data[0]!);
    if (!progress.allComplete) {
      await notify(
        referral.data.referrer_id,
        "Referral milestone reached",
        `${description} — ${formatMoney(progress.pendingAmount)} pending, unlocks at ${progress.total}/${progress.total}.`,
        "referral",
      );
    }
  }

  // Re-checked on every call: an earlier run may have recorded the final
  // milestone but failed before the payout, so this is the retry path too.
  await releaseReferralReward(referralId);
}

/**
 * Releases the full referral reward into the referrer's MAIN wallet, once, after
 * all three milestones are complete and inside the 365-day window.
 *
 * The release claim (`reward_released_at`) and the referrer credit commit in a
 * single transaction (referral_release_reward), which re-checks milestones and
 * the window under a row lock. Duplicate events, retries and concurrent callers
 * can only ever produce a single credit, and a failed credit no longer burns
 * the claim. Legacy rows that already hold part of the reward are only topped
 * up to the maximum.
 */
async function releaseReferralReward(referralId: string) {
  const referral = await supabaseAdmin
    .from("referrals")
    .select("*")
    .eq("id", referralId)
    .maybeSingle();
  if (!referral.data) return;
  if (referral.data.reward_released_at) return; // already released

  // Cheap pre-checks; the RPC re-checks both under the lock.
  const progress = deriveReferralProgress(referral.data);
  if (!progress.allComplete) return; // still pending
  if (progress.expired) return; // outside the window — nothing is released

  let result: Awaited<ReturnType<typeof releaseReferralRewardRpc>>;
  try {
    result = await releaseReferralRewardRpc({
      referralId,
      maxBonus: REFERRAL_MAX_BONUS,
      windowDays: REFERRAL_WINDOW_DAYS,
      description: `Referral reward — friend completed all ${REFERRAL_MILESTONE_COUNT} milestones`,
    });
  } catch (error) {
    // Nothing committed. Every later milestone event re-runs this release, so
    // it is retried rather than lost; never fail the caller's own credit.
    console.error("[referral] release failed", { referralId, error });
    return;
  }
  if (!result.released || result.payout <= 0) return;

  await notify(
    referral.data.referrer_id,
    "Referral reward unlocked",
    `${formatMoney(result.payout)} has been added to your wallet.`,
    "referral",
  );
}

/** Looks up the referral row for a referred user and credits a milestone once. */
export async function payReferralMilestone(
  referredUserId: string,
  milestone: ReferralMilestone,
  description: string,
) {
  const referral = await supabaseAdmin
    .from("referrals")
    .select("*")
    .eq("referred_id", referredUserId)
    .maybeSingle();
  if (!referral.data) return;

  // Already settled in full — nothing further to record or pay.
  if (referral.data.reward_released_at) return;

  const expired =
    Date.now() - new Date(referral.data.created_at).getTime() > REFERRAL_WINDOW_DAYS * 86_400_000;

  // Past the 1-year window the referral pays nothing and already-credited
  // milestones are reversed from the referrer's balance.
  if (expired) {
    // Mark the state so the Referral screen can show it, whichever event fired.
    if (referral.data.status !== "expired") {
      await supabaseAdmin
        .from("referrals")
        .update({ status: "expired" })
        .eq("id", referral.data.id);
    }
    if (milestone !== "withdrawal") return;
    if (Number(referral.data.bonus_amount ?? 0) <= 0) return;
    // Debit, ledger row and bonus_amount reset commit together, exactly once.
    try {
      const reversal = await reverseExpiredReferralRpc(
        referral.data.id,
        "Referral rewards reversed (1-year limit)",
      );
      if (!reversal.reversed) return;
    } catch (error) {
      console.error("[referral] expiry reversal failed", { referralId: referral.data.id, error });
      return;
    }
    await notify(
      referral.data.referrer_id,
      "Referral rewards reversed",
      "A referral did not complete all milestones within 1 year.",
      "referral",
    );
    return;
  }

  await creditReferralMilestone(referral.data.id, milestone, description);
}

/**
 * Credits a publisher wallet. Atomic (wallet_apply): the balance increment and
 * its wallet_transactions row commit together under a row lock, so concurrent
 * credits can no longer overwrite each other. Throws "Wallet unavailable." if
 * nothing was credited.
 *
 * `referenceId` (optional) links the ledger row to its source record.
 */
export async function creditWallet(
  userId: string,
  amount: number,
  source: string,
  description: string,
  kind = "earned",
  referenceId: string | null = null,
): Promise<WalletApplyResult> {
  let result: WalletApplyResult;
  try {
    result = await walletApply({ userId, amount, source, kind, description, referenceId });
  } catch (error) {
    console.error("[wallet] credit failed", { userId, source, error });
    throw new Error("Wallet unavailable.");
  }
  // Same rule as before: lifetime_earned was 0 before this credit.
  const firstEarning = !result.duplicate && result.previousLifetimeEarned === 0;
  if (firstEarning && ["quest", "task", "offer"].includes(source)) {
    try {
      await payReferralMilestone(userId, "earning", "Referral: friend's first earning");
    } catch (error) {
      // The credit has committed; referral automation must never fail it.
      console.error("[referral] earning milestone failed", { userId, error });
    }
  }

  return result;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Bumps the daily streak; credits a bonus every STREAK_GOAL consecutive days. */
export async function touchStreakImpl(userId: string) {
  const profile = await supabaseAdmin
    .from("profiles")
    .select("streak_count, streak_date")
    .eq("id", userId)
    .maybeSingle();
  if (!profile.data) return { streak: 0, credited: false };

  const day = today();
  if (profile.data.streak_date === day) {
    return { streak: profile.data.streak_count, credited: false };
  }

  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const streak = profile.data.streak_date === yesterday ? profile.data.streak_count + 1 : 1;

  // Claim today's bump only if nobody else did since we read it, so two
  // overlapping requests can't both count the day (or both pay the bonus).
  const bump = supabaseAdmin
    .from("profiles")
    .update({ streak_count: streak, streak_date: day })
    .eq("id", userId);
  const claimed = await (
    profile.data.streak_date
      ? bump.eq("streak_date", profile.data.streak_date)
      : bump.is("streak_date", null)
  ).select("id");
  if (!claimed.data?.length) return { streak: profile.data.streak_count, credited: false };

  if (streak > 0 && streak % STREAK_GOAL === 0) {
    try {
      // One bonus per user per day, enforced by the idempotent ledger reference.
      const credit = await creditWallet(
        userId,
        STREAK_BONUS,
        "streak",
        `${STREAK_GOAL}-day streak bonus`,
        "bonus",
        deterministicReferenceId("streak", userId, day),
      );
      if (!credit.duplicate) {
        await notify(
          userId,
          "Streak bonus",
          `You earned $${STREAK_BONUS.toFixed(2)} for your streak.`,
          "bonus",
        );
      }
      return { streak, credited: !credit.duplicate };
    } catch (error) {
      // The streak bump runs inside quest/task flows; a failed bonus must not
      // fail the earning that triggered it.
      console.error("[wallet] streak bonus failed", { userId, day, error });
      return { streak, credited: false };
    }
  }
  return { streak, credited: false };
}

export async function startQuestImpl(userId: string, questKey: string) {
  const { getQuestByKey, assertQuestNotLocked } = await import("./quests.server");
  const quest = await getQuestByKey(questKey);

  // SECURITY: Block starting ads quests when ads are disabled
  if (quest.quest_type === "ads") {
    const adsEnabled = await areAdsEnabledImpl();
    if (!adsEnabled) {
      throw new Error("Ad not available right now.");
    }
  }

  // Enforce lock server-side before allowing any quest progress.
  await assertQuestNotLocked(userId, quest);

  const open = await supabaseAdmin
    .from("quest_sessions")
    .select("*")
    .eq("user_id", userId)
    .eq("quest_key", questKey)
    .eq("status", "started")
    .maybeSingle();
  if (open.data) return open.data;

  const created = await supabaseAdmin
    .from("quest_sessions")
    .insert({
      user_id: userId,
      quest_key: quest.key,
      ads_required: quest.ads_required,
      reward_amount: quest.reward_amount,
      quest_type: quest.quest_type,
      current_step: 0,
    } as never)
    .select("*")
    .single();
  if (created.error) throw new Error("Could not start this quest.");
  return created.data;
}

export async function reportAdImpl(userId: string, sessionId: string, provider?: string) {
  // SECURITY: Check if ads are enabled globally
  const adsEnabled = await areAdsEnabledImpl();
  if (!adsEnabled) {
    throw new Error("Ad not available right now.");
  }

  // SECURITY: Reject placeholder, none, or missing provider
  if (!provider || provider === "placeholder" || provider === "none") {
    throw new Error("Ad not available right now.");
  }

  const session = await supabaseAdmin
    .from("quest_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("user_id", userId)
    .single();
  if (session.error || !session.data) throw new Error("Quest session not found.");
  // 'verified' = the final ad was counted but crediting didn't finish (e.g. a
  // transient wallet error). Finish it instead of refusing; the credit is
  // idempotent per session, so this can never pay twice.
  if (session.data.status === "verified") return finishAdQuest(userId, session.data);
  if (session.data.status !== "started") throw new Error("This quest is already finished.");

  const nextCount = session.data.ads_watched + 1;

  // Server-side timing check: the elapsed wall clock must plausibly fit the ads.
  const elapsedSeconds = (Date.now() - new Date(session.data.started_at).getTime()) / 1000;
  if (elapsedSeconds < nextCount * MIN_SECONDS_PER_AD) {
    throw new Error("Ad was not watched long enough to count.");
  }

  // Rolling-hour rate limit across all sessions.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const recent = await supabaseAdmin
    .from("quest_sessions")
    .select("ads_watched")
    .eq("user_id", userId)
    .gte("started_at", hourAgo);
  const recentAds = (recent.data ?? []).reduce((sum, r) => sum + r.ads_watched, 0);
  if (recentAds >= MAX_ADS_PER_HOUR) {
    throw new Error("You've hit the hourly limit. Try again a little later.");
  }

  const done = nextCount >= session.data.ads_required;
  // Conditional on the count we read: two overlapping reports of the same ad
  // can't both count it (or both reach the credit below).
  const updated = await supabaseAdmin
    .from("quest_sessions")
    .update({
      ads_watched: nextCount,
      status: done ? "verified" : "started",
      verified_at: done ? new Date().toISOString() : null,
    })
    .eq("id", sessionId)
    .eq("status", "started")
    .eq("ads_watched", session.data.ads_watched)
    .select("*")
    .maybeSingle();
  if (updated.error) throw new Error("Could not record that ad.");
  if (!updated.data) throw new Error("That ad was already counted. Please try again.");

  await touchStreakImpl(userId);

  {
    const { recordTaskEvent } = await import("./tasks/engine.server");
    await recordTaskEvent({
      userId,
      eventType: "ad_watch",
      eventKey: `${sessionId}:${nextCount}`,
    });
  }

  if (done) return finishAdQuest(userId, updated.data);

  return { ...updated.data, credited: false };
}

/**
 * Pays a 'verified' ads quest session and marks it credited. Safe to call more
 * than once: the credit is keyed on the session id, so only the first call pays
 * (and notifies).
 */
async function finishAdQuest(userId: string, session: Tables<"quest_sessions">) {
  const reward = Number(session.reward_amount);
  const credit = await creditWallet(
    userId,
    reward,
    "quest",
    `Starter quest — ${session.ads_required} ads`,
    "earned",
    session.id,
  );
  await supabaseAdmin
    .from("quest_sessions")
    .update({ status: "credited", credited_at: new Date().toISOString() })
    .eq("id", session.id)
    .eq("status", "verified");
  if (!credit.duplicate) {
    await notify(userId, "Quest completed", `You earned $${reward.toFixed(2)}.`, "quest");
  }
  // Drives the quest_count task type. Keyed on the session id so one completed
  // quest counts once, however many times this path is retried.
  {
    const { recordTaskEvent } = await import("./tasks/engine.server");
    await recordTaskEvent({ userId, eventType: "quest_completed", eventKey: session.id });
  }
  return { ...session, status: "credited", credited: true };
}

export async function completeTaskImpl(userId: string, taskId: string) {
  const task = await supabaseAdmin.from("tasks").select("*").eq("id", taskId).single();
  if (task.error || !task.data?.is_active) throw new Error("Task unavailable.");
  if ((task.data as { task_type?: string }).task_type !== "manual") {
    throw new Error("This task completes automatically from your activity.");
  }
  // Lock gate for manual tasks. Automated tasks are gated inside syncUserTasks;
  // this is the only path by which a user can advance a task by hand.
  {
    const { assertTaskNotLocked } = await import("./tasks/engine.server");
    await assertTaskNotLocked(
      userId,
      task.data as unknown as {
        title: string;
        lock_type?: string | null;
        unlock_at?: string | null;
      },
    );
  }

  const existing = await supabaseAdmin
    .from("user_tasks")
    .select("*")
    .eq("user_id", userId)
    .eq("task_id", taskId)
    .eq("period_key", "lifetime")
    .maybeSingle();
  if (existing.data?.status === "completed") {
    // Completed but never paid (the credit failed after the row was saved):
    // finish paying instead of refusing. Idempotent per user_tasks row.
    if (existing.data.reward_status !== "paid") {
      await payManualTask(userId, existing.data.id, task.data.title, Number(task.data.reward));
      return { progress: existing.data.progress, completed: true };
    }
    throw new Error("Task already completed.");
  }

  const progress = Math.min((existing.data?.progress ?? 0) + 1, task.data.steps_total);
  const completed = progress >= task.data.steps_total;

  // reward_status stays 'pending' until the credit has committed, so a failed
  // credit is retried by the next tap instead of being lost.
  const saved = await supabaseAdmin
    .from("user_tasks")
    .upsert(
      {
        user_id: userId,
        task_id: taskId,
        period_key: "lifetime",
        target: task.data.steps_total,
        progress,
        status: completed ? "completed" : "active",
        completed_at: completed ? new Date().toISOString() : null,
        reward_status: "pending",
        rewarded_at: null,
      },
      { onConflict: "user_id,task_id,period_key" },
    )
    .select("id")
    .single();
  if (saved.error || !saved.data) throw new Error("Couldn't update that task.");

  await touchStreakImpl(userId);

  if (completed) {
    await payManualTask(userId, saved.data.id, task.data.title, Number(task.data.reward));
  }
  return { progress, completed };
}

/**
 * Pays a completed manual task once. Two overlapping final taps both reach
 * here; the credit is keyed on the user_tasks row id, so only one pays (and
 * notifies), and both then mark the row paid.
 */
async function payManualTask(userId: string, userTaskId: string, title: string, reward: number) {
  const credit = await creditWallet(userId, reward, "task", title, "earned", userTaskId);
  await supabaseAdmin
    .from("user_tasks")
    .update({ reward_status: "paid", rewarded_at: new Date().toISOString() })
    .eq("id", userTaskId)
    .eq("reward_status", "pending");
  if (!credit.duplicate) {
    await notify(userId, "Task completed", `${title} — $${reward.toFixed(2)} added.`, "task");
  }
}

export async function claimOfferImpl(
  userId: string, 
  offerId: string, 
  proofUrl: string | null,
  country: string | null = null
) {
  // Check maintenance mode
  try {
    const maintenanceStatus = await supabaseAdmin.rpc("get_maintenance_status");
    if (maintenanceStatus.data?.enabled) {
      // Check if user is admin
      const { data: roles } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", userId)
        .eq("role", "admin")
        .maybeSingle();
      
      if (!roles) {
        throw new Error("The app is currently under maintenance. Please try again later.");
      }
    }
  } catch (error: any) {
    // If it's our maintenance error, throw it
    if (error.message.includes("maintenance")) throw error;
    // Otherwise fail open (don't block on status check errors)
  }

  const offer = await supabaseAdmin.from("offers").select("*").eq("id", offerId).single();
  if (offer.error || !offer.data.is_active) throw new Error("Offer unavailable.");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = offer.data as any;

  // Check country availability for network offers
  if (o.source === "network" && country) {
    const { data: availability } = await supabaseAdmin
      .from("offer_country_availability")
      .select("offer_id")
      .eq("offer_id", offerId)
      .eq("country", country)
      .maybeSingle();

    // Also check if this offer has ANY availability entries
    const { data: hasAnyAvailability } = await supabaseAdmin
      .from("offer_country_availability")
      .select("offer_id")
      .eq("offer_id", offerId)
      .limit(1)
      .maybeSingle();

    // Reject if offer has availability entries but not for this country
    if (hasAnyAvailability && !availability) {
      await logAutomation({
        eventType: "offer_claim",
        status: "error",
        source: "claim_country_blocked",
        userId,
        referenceId: offerId,
        message: "Blocked claim for offer not available in user country",
        context: { 
          offerTitle: o.title,
          providerSlug: o.provider_slug,
          userCountry: country,
          offerSource: o.source
        },
      });
      throw new Error("This offer is not available in your region.");
    }
  }

  // Auto-postback offers are credited by the network's postback — never the in-app button.
  // Block manual pending claims unless explicitly from admin (future enhancement)
  if (o.payout_mode === "auto_postback") {
    await logAutomation({
      eventType: "offer_claim",
      status: "error",
      source: "claim_offer_blocked",
      userId,
      referenceId: offerId,
      message: "Blocked manual claim for auto_postback offer",
      context: { 
        offerTitle: o.title,
        providerSlug: o.provider_slug,
        payoutMode: o.payout_mode
      },
    });
    throw new Error("This offer is credited automatically once you complete it.");
  }

  // Type 3 (no URL): proof is required
  const hasClickUrl = Boolean(o.click_url?.trim());
  if (!hasClickUrl && !proofUrl) {
    throw new Error("Proof is required for this task.");
  }

  // Proof required for limited-deal offers AND for offers on 'manual_proof' mode.
  const proofRequired = Boolean(o.is_limited_deal) || o.payout_mode === "manual_proof";
  if (proofRequired && hasClickUrl && !proofUrl) {
    throw new Error("Please upload proof of completion before submitting.");
  }

  // Deal-group lock: mirror the RLS filter server-side so the API is not
  // fooled by a client that skipped the client-side check.
  if (o.deal_group_id) {
    const sibling = await supabaseAdmin
      .from("offer_claims")
      .select("id, offers:offer_id(deal_group_id)")
      .eq("user_id", userId)
      .neq("status", "rejected");
    const locked = (sibling.data ?? []).some(
      (c) =>
        (c.offers as unknown as { deal_group_id?: string | null } | null)?.deal_group_id ===
        o.deal_group_id,
    );
    if (locked) {
      throw new Error("You already have a claim in this deal group — only one is allowed.");
    }
  }

  const existing = await supabaseAdmin
    .from("offer_claims")
    .select("*")
    .eq("user_id", userId)
    .eq("offer_id", offerId)
    .in("status", ["started", "pending", "approved"])
    .maybeSingle();
  if (existing.data) {
    if (existing.data.status === "started") {
      throw new Error("You already started this offer. Upload your proof to complete it.");
    }
    throw new Error("You already submitted this offer for review.");
  }

  const created = await supabaseAdmin
    .from("offer_claims")
    .insert({
      user_id: userId,
      offer_id: offerId,
      reward_amount: o.reward_amount,
      proof_url: proofUrl,
      status: "pending",
      country: country,
    } as never)
    .select("*")
    .single();
  if (created.error) throw new Error("Could not submit that offer.");

  await notify(
    userId,
    "Offer submitted",
    `${o.title} is pending review. We'll credit it once approved.`,
    "offer",
  );
  return created.data;
}

/** Start an offer claim for URL+proof workflow (Type 2) */
export async function startOfferClaimImpl(
  userId: string, 
  offerId: string,
  country: string | null = null
) {
  const offer = await supabaseAdmin.from("offers").select("*").eq("id", offerId).single();
  if (offer.error || !offer.data.is_active) throw new Error("Offer unavailable.");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const o = offer.data as any;

  // Check country availability for network offers
  if (o.source === "network" && country) {
    const { data: availability } = await supabaseAdmin
      .from("offer_country_availability")
      .select("offer_id")
      .eq("offer_id", offerId)
      .eq("country", country)
      .maybeSingle();

    // Also check if this offer has ANY availability entries
    const { data: hasAnyAvailability } = await supabaseAdmin
      .from("offer_country_availability")
      .select("offer_id")
      .eq("offer_id", offerId)
      .limit(1)
      .maybeSingle();

    // Reject if offer has availability entries but not for this country
    if (hasAnyAvailability && !availability) {
      await logAutomation({
        eventType: "offer_claim",
        status: "error",
        source: "start_claim_country_blocked",
        userId,
        referenceId: offerId,
        message: "Blocked start claim for offer not available in user country",
        context: { 
          offerTitle: o.title,
          providerSlug: o.provider_slug,
          userCountry: country,
          offerSource: o.source
        },
      });
      throw new Error("This offer is not available in your region.");
    }
  }

  // Only for manual_proof offers with a URL
  if (o.payout_mode !== "manual_proof" || !o.click_url?.trim()) {
    throw new Error("This offer doesn't support the start workflow.");
  }

  // Deal-group lock check
  if (o.deal_group_id) {
    const sibling = await supabaseAdmin
      .from("offer_claims")
      .select("id, offers:offer_id(deal_group_id)")
      .eq("user_id", userId)
      .neq("status", "rejected");
    const locked = (sibling.data ?? []).some(
      (c) =>
        (c.offers as unknown as { deal_group_id?: string | null } | null)?.deal_group_id ===
        o.deal_group_id,
    );
    if (locked) {
      throw new Error("You already have a claim in this deal group — only one is allowed.");
    }
  }

  const existing = await supabaseAdmin
    .from("offer_claims")
    .select("*")
    .eq("user_id", userId)
    .eq("offer_id", offerId)
    .in("status", ["started", "pending", "approved"])
    .maybeSingle();

  if (existing.data) {
    // Idempotent: if already started, return it
    if (existing.data.status === "started") {
      return existing.data;
    }
    throw new Error("You already submitted this offer.");
  }

  const created = await supabaseAdmin
    .from("offer_claims")
    .insert({
      user_id: userId,
      offer_id: offerId,
      reward_amount: o.reward_amount,
      status: "started",
      country: country,
    } as never)
    .select("*")
    .single();

  if (created.error) throw new Error("Could not start this offer.");
  return created.data;
}

/** Submit proof for a started claim */
export async function submitOfferProofImpl(userId: string, offerId: string, proofPath: string) {
  // Validate proof path belongs to user (same as upload verification)
  if (!proofPath.startsWith(`offer-proof/${userId}/`)) {
    throw new Error("Invalid proof path.");
  }

  const claim = await supabaseAdmin
    .from("offer_claims")
    .select("*, offers:offer_id(*)")
    .eq("user_id", userId)
    .eq("offer_id", offerId)
    .eq("status", "started")
    .maybeSingle();

  if (!claim.data) {
    throw new Error("No started claim found. Start the offer first.");
  }

  // Idempotent: if proof already submitted, return success
  if (claim.data.proof_url) {
    // Update to pending if somehow still started
    if (claim.data.status === "started") {
      await supabaseAdmin
        .from("offer_claims")
        .update({ status: "pending", proof_url: proofPath } as never)
        .eq("id", claim.data.id);
    }
    return claim.data;
  }

  const updated = await supabaseAdmin
    .from("offer_claims")
    .update({
      status: "pending",
      proof_url: proofPath,
    } as never)
    .eq("id", claim.data.id)
    .select("*")
    .single();

  if (updated.error) throw new Error("Could not submit proof.");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const offer = claim.data.offers as any;
  await notify(
    userId,
    "Proof submitted",
    `${offer.title} is pending review. We'll credit it once approved.`,
    "offer",
  );

  return updated.data;
}

export async function savePayoutMethodImpl(
  userId: string,
  input: {
    methodType: string;
    label: string;
    holderName?: string | null;
    upiId?: string | null;
    paypalEmail?: string | null;
    accountNumber?: string | null;
    countryBankCode?: string | null;
    bankName?: string | null;
    country?: string | null;
    giftCardRecipientEmail?: string | null;
    walletAddress?: string | null;
    binancePayId?: string | null;
  },
) {
  const methodSpec = payoutMethodSpec(input.methodType);
  if (!methodSpec?.available) {
    throw new Error(`${methodSpec?.label ?? "That payout method"} is not available yet.`);
  }

  // Validate crypto wallet addresses server-side
  if (input.walletAddress) {
    const { validateCryptoAddress } = await import("./payout-methods");
    const validation = validateCryptoAddress(input.methodType, input.walletAddress);
    if (!validation.valid) {
      throw new Error(validation.error || "Invalid wallet address");
    }
  }

  // Validate Binance Pay ID server-side
  if (input.binancePayId) {
    const { validateBinancePayId } = await import("./payout-methods");
    const validation = validateBinancePayId(input.binancePayId);
    if (!validation.valid) {
      throw new Error(validation.error || "Invalid Binance Pay ID or email");
    }
  }

  const { data, error } = await supabaseAdmin
    .from("payout_methods")
    .insert({
      user_id: userId,
      method_type: input.methodType,
      label: input.label || methodSpec.label,
      holder_name: input.holderName?.trim() || null,
      upi_id: input.upiId?.trim() || null,
      paypal_email: input.paypalEmail?.trim() || null,
      account_number: input.accountNumber?.trim() || null,
      country_bank_code: input.countryBankCode?.trim() || null,
      bank_name: input.bankName?.trim() || null,
      country: input.country?.trim() || null,
      gift_card_recipient_email: input.giftCardRecipientEmail?.trim() || null,
      wallet_address: input.walletAddress?.trim() || null,
      binance_pay_id: input.binancePayId?.trim() || null,
    })
    .select("*")
    .single();

  if (error) {
    console.error("[payout-method] save failed", { userId, error });
    throw new Error("Could not save that payout method.");
  }

  return data;
}

export async function createWithdrawalImpl(userId: string, amount: number, payoutMethodId: string) {
  // Check maintenance mode
  try {
    const maintenanceStatus = await supabaseAdmin.rpc("get_maintenance_status");
    if (maintenanceStatus.data?.enabled) {
      // Check if user is admin
      const { data: roles } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", userId)
        .eq("role", "admin")
        .maybeSingle();
      
      if (!roles) {
        throw new Error("The app is currently under maintenance. Please try again later.");
      }
    }
  } catch (error: any) {
    // If it's our maintenance error, throw it
    if (error.message.includes("maintenance")) throw error;
    // Otherwise fail open (don't block on status check errors)
  }

  if (!Number.isFinite(amount) || amount < MIN_WITHDRAWAL) {
    throw new Error(`Minimum withdrawal is $${MIN_WITHDRAWAL.toFixed(2)}.`);
  }

  // Selected with "*" so the method can be snapshotted onto the request below.
  const method = await supabaseAdmin
    .from("payout_methods")
    .select("*")
    .eq("id", payoutMethodId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!method.data) throw new Error("Choose a valid payout method.");

  const methodSpec = payoutMethodSpec(method.data.method_type);
  if (!methodSpec?.available) {
    throw new Error(`${methodSpec?.label ?? "That payout method"} is not available yet.`);
  }

  // Enforce per-method minimum withdrawal for crypto
  const methodMin = methodSpec.minWithdrawalUsd ?? MIN_WITHDRAWAL;
  if (amount < methodMin) {
    throw new Error(
      `Minimum withdrawal for ${methodSpec.label} is $${methodMin.toFixed(2)}.`,
    );
  }

  // Calculate network fee for crypto methods
  const networkFee = methodSpec.networkFeeUsd ?? 0;
  if (networkFee > 0 && amount <= networkFee) {
    throw new Error(
      `Withdrawal amount must be greater than the network fee of $${networkFee.toFixed(2)}.`,
    );
  }

  // Balance check, one-pending rule, hold and ledger row run in one locked
  // transaction (withdrawal_request), so two simultaneous requests can no
  // longer both pass. method_type and the masked snapshot are captured so the
  // request stays auditable even if the payout method is later edited/deleted.
  let created: Awaited<ReturnType<typeof requestWithdrawalRpc>>;
  try {
    created = await requestWithdrawalRpc({
      userId,
      amount,
      payoutMethodId,
      methodType: method.data.method_type,
      snapshot: buildPayoutSnapshot(method.data) as Json,
      networkFee: networkFee > 0 ? networkFee : null,
    });
  } catch (error) {
    if (isWalletError(error, "WITHDRAWAL_INSUFFICIENT")) {
      throw new Error("That's more than your available balance.");
    }
    if (isWalletError(error, "WITHDRAWAL_ALREADY_PENDING")) {
      throw new Error("You already have a withdrawal awaiting review.");
    }
    if (isWalletError(error, "WALLET_NOT_FOUND")) throw new Error("Wallet unavailable.");
    console.error("[wallet] withdrawal request failed", { userId, error });
    throw new Error("Could not submit that withdrawal.");
  }

  const netAmount = amount - networkFee;
  const feeNotice = networkFee > 0 ? ` (you receive $${netAmount.toFixed(2)} after a $${networkFee.toFixed(2)} network fee)` : "";
  await notify(
    userId,
    "Withdrawal submitted",
    `$${amount.toFixed(2)} is pending review${feeNotice}.`,
    "wallet",
  );
  return created;
}

export async function cancelWithdrawalImpl(userId: string, id: string) {
  // Status change, hold release and ledger update commit together; only the
  // owner's pending request can be cancelled.
  try {
    await cancelWithdrawalRpc(userId, id);
  } catch (error) {
    if (isWalletError(error, "WITHDRAWAL_NOT_CANCELLABLE")) {
      throw new Error("This request can't be cancelled.");
    }
    console.error("[wallet] withdrawal cancel failed", { userId, id, error });
    throw new Error("Couldn't cancel that request.");
  }
  return { ok: true };
}

type RoleRpcClient = {
  rpc: (
    fn: "has_role",
    args: { _user_id: string; _role: "admin" },
  ) => PromiseLike<{ data: unknown }>;
};

export async function assertAdmin(supabase: RoleRpcClient, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (data !== true) throw new Error("Forbidden");
}

export async function adminUpdateWithdrawalImpl(
  adminId: string,
  id: string,
  status: string,
  note: string | null,
  referenceId: string | null = null,
  transactionHash: string | null = null,
) {
  if (status !== "approved" && status !== "rejected") throw new Error("Unsupported status.");

  // Fetch the withdrawal request to check if it's a crypto method
  const withdrawal = await supabaseAdmin
    .from("withdrawal_requests")
    .select("method_type, status, amount, user_id")
    .eq("id", id)
    .maybeSingle();
  
  if (!withdrawal.data) throw new Error("Request not found.");

  // Crypto methods require transaction_hash when approving
  const { isCryptoMethod } = await import("./payout-methods");
  if (status === "approved" && isCryptoMethod(withdrawal.data.method_type) && !transactionHash?.trim()) {
    throw new Error("Transaction hash is required for crypto withdrawals.");
  }

  // Binance Pay requires order ID (stored as transaction_hash) when approving
  if (status === "approved" && withdrawal.data.method_type === "binance_pay" && !transactionHash?.trim()) {
    throw new Error("Binance Pay order ID is required.");
  }

  const statusBefore = withdrawal.data.status;

  // Money moves only on the transition out of 'pending', under a row lock
  // (withdrawal_settle). Re-approving an approved request only updates the
  // fulfilment reference / note / transaction_hash — it used to deduct the balance again.
  let result: Awaited<ReturnType<typeof settleWithdrawalRpc>>;
  try {
    result = await settleWithdrawalRpc({
      requestId: id,
      decision: status,
      note,
      reference: referenceId,
      transactionHash,
    });
  } catch (error) {
    if (isWalletError(error, "WITHDRAWAL_NOT_FOUND")) throw new Error("Request not found.");
    if (isWalletError(error, "WITHDRAWAL_ALREADY_SETTLED")) {
      throw new Error("This request has already been settled.");
    }
    console.error("[wallet] withdrawal settle failed", { id, status, error });
    throw new Error("Could not update that withdrawal.");
  }
  if (!result.settled) return { ok: true, alreadySettled: true };

  const amount = result.amount;
  if (result.status === "approved") {
    await notify(
      result.userId,
      "Withdrawal approved",
      note ?? `$${amount.toFixed(2)} has been sent to your payout method.`,
      "wallet",
    );
    try {
      await payReferralMilestone(
        result.userId,
        "withdrawal",
        "Referral: friend's first withdrawal",
      );
    } catch (error) {
      console.error("[referral] withdrawal milestone failed", { userId: result.userId, error });
    }
  } else {
    await notify(
      result.userId,
      "Withdrawal rejected",
      note ?? "Please contact support for details.",
      "wallet",
    );
  }

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: status === "approved" ? "withdrawal_approve" : "withdrawal_reject",
    targetType: "withdrawal",
    targetId: id,
    before: { status: statusBefore, amount: withdrawal.data.amount },
    after: { status, amount: withdrawal.data.amount },
    note: note || undefined,
  });

  return { ok: true };
}

export async function adminUpdateOfferClaimImpl(
  adminId: string,
  id: string,
  status: string,
  note: string | null,
) {
  if (status !== "approved" && status !== "rejected") throw new Error("Unsupported status.");
  const claim = await supabaseAdmin.from("offer_claims").select("*").eq("id", id).single();
  if (claim.error) throw new Error("Claim not found.");
  // Idempotent: a repeat submit (double click / retry) is a no-op, not an error.
  // Fast path only — offer_claim_settle re-checks under a row lock, which is
  // what stops two concurrent approvals from both paying.
  if (claim.data.status !== "pending") return { ok: true, alreadyReviewed: true };

  const statusBefore = claim.data.status;
  const rewardBefore = claim.data.reward_amount;

  // For limited-deal offers, always recompute the reward at approval time from
  // the offer's CURRENT config — never trust the snapshot captured at claim
  // submission (the offer's actual_cost / percentage / cap may have changed).
  // null = pay the claim's snapshot.
  let rewardOverride: number | null = null;
  if (status === "approved") {
    const offer = await supabaseAdmin
      .from("offers")
      .select("*")
      .eq("id", claim.data.offer_id)
      .maybeSingle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const o = offer.data as any;
    if (o?.is_limited_deal) {
      const { computeLimitedDealReward } = await import("./offers/proof.server");
      rewardOverride = computeLimitedDealReward({
        actual_cost: o.actual_cost,
        payout_percentage: o.payout_percentage,
        max_payout_cap: o.max_payout_cap,
      });
    }
  }

  // Status change, stored reward and wallet credit commit together, exactly
  // once: an approved claim can no longer end up unpaid, and a concurrent
  // second approval is a no-op.
  let result: Awaited<ReturnType<typeof settleOfferClaimRpc>>;
  try {
    result = await settleOfferClaimRpc({
      claimId: id,
      decision: status,
      note,
      reward: rewardOverride,
    });
  } catch (error) {
    if (isWalletError(error, "CLAIM_NOT_FOUND")) throw new Error("Claim not found.");
    console.error("[wallet] offer claim settle failed", { id, status, error });
    throw new Error("Could not update that claim.");
  }
  if (!result.settled) return { ok: true, alreadyReviewed: true };

  if (result.status === "approved") {
    // creditWallet used to fire this for source "offer"; the RPC credits directly.
    if (result.previousLifetimeEarned === 0) {
      try {
        await payReferralMilestone(result.userId, "earning", "Referral: friend's first earning");
      } catch (error) {
        console.error("[referral] earning milestone failed", { userId: result.userId, error });
      }
    }
    const { recordTaskEvent } = await import("./tasks/engine.server");
    await recordTaskEvent({
      userId: result.userId,
      eventType: "offer_completion",
      eventKey: claim.data.id,
    });
    await notify(
      result.userId,
      "Offer approved",
      `$${result.reward.toFixed(2)} was added to your wallet.`,
      "offer",
    );
  } else {
    await notify(
      claim.data.user_id,
      "Offer rejected",
      note ?? "That offer couldn't be verified.",
      "offer",
    );
  }

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: status === "approved" ? "claim_approve" : "claim_reject",
    targetType: "offer_claim",
    targetId: id,
    before: { status: statusBefore, reward_amount: rewardBefore },
    after: { status, reward_amount: result.reward },
    note: note || undefined,
  });

  return { ok: true };
}

export async function adminRespondTicketImpl(
  adminId: string,
  id: string,
  response: string,
  status: string,
) {
  const ticket = await supabaseAdmin.from("support_tickets").select("*").eq("id", id).single();
  if (ticket.error) throw new Error("Ticket not found.");

  const statusBefore = ticket.data.status;

  await supabaseAdmin
    .from("support_tickets")
    .update({ admin_response: response, status })
    .eq("id", id);
  await notify(ticket.data.user_id, "Support replied", response, "support");

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "ticket_respond",
    targetType: "support_ticket",
    targetId: id,
    before: { status: statusBefore },
    after: { status },
    note: response.substring(0, 200),
  });

  return { ok: true };
}

export async function adminSetFlagImpl(adminId: string, userId: string, flagged: boolean) {
  const before = await supabaseAdmin
    .from("profiles")
    .select("is_flagged, email, name")
    .eq("id", userId)
    .single();

  await supabaseAdmin.from("profiles").update({ is_flagged: flagged }).eq("id", userId);

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: flagged ? "user_flag" : "user_unflag",
    targetType: "user",
    targetId: userId,
    before: { is_flagged: before.data?.is_flagged },
    after: { is_flagged: flagged },
    note: `${before.data?.email || before.data?.name || userId}`,
  });

  return { ok: true };
}

export async function adminAdjustWalletImpl(
  adminId: string,
  userId: string,
  amount: number,
  reason: string,
) {
  // Get user's wallet balance before adjustment for audit
  const userBefore = await supabaseAdmin
    .from("profiles")
    .select("wallet_balance, lifetime_earned")
    .eq("id", userId)
    .single();

  // Atomic delta; refuses to take the balance below zero (checked under the lock).
  // Positive adjustments count toward lifetime_earned, negative ones don't.
  try {
    await walletApply({
      userId,
      amount,
      source: "adjustment",
      kind: amount >= 0 ? "bonus" : "adjustment",
      description: reason,
      lifetimeEarnedDelta: amount > 0 ? amount : 0,
    });
  } catch (error) {
    if (isWalletError(error, "WALLET_NOT_FOUND")) throw new Error("User not found.");
    if (isWalletError(error, "WALLET_NEGATIVE")) {
      // Checked against the available balance (wallet − funds held for a
      // pending withdrawal).
      throw new Error("That adjustment would make the available balance negative.");
    }
    console.error("[wallet] admin adjustment failed", { userId, error });
    throw new Error("Could not adjust that wallet.");
  }

  // Get user's wallet balance after adjustment for audit
  const userAfter = await supabaseAdmin
    .from("profiles")
    .select("wallet_balance, lifetime_earned")
    .eq("id", userId)
    .single();

  await notify(
    userId,
    "Wallet adjusted",
    `${reason} (${amount >= 0 ? "+" : "−"}$${Math.abs(amount).toFixed(2)})`,
    "wallet",
  );

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "wallet_adjust",
    targetType: "user",
    targetId: userId,
    before: {
      wallet_balance: userBefore.data?.wallet_balance,
      lifetime_earned: userBefore.data?.lifetime_earned,
    },
    after: {
      wallet_balance: userAfter.data?.wallet_balance,
      lifetime_earned: userAfter.data?.lifetime_earned,
    },
    note: `${amount >= 0 ? "+" : ""}${amount}: ${reason}`,
  });

  return { ok: true };
}

export async function adminOverviewImpl() {
  // Call the SQL function for accurate totals over ALL profiles (not just latest 200)
  const totalsResult = await supabaseAdmin.rpc("admin_compute_totals");
  const totalsRow = totalsResult.data?.[0];

  const totals = {
    users: Number(totalsRow?.total_users ?? 0),
    flagged: Number(totalsRow?.flagged_users ?? 0),
    earned: Number(totalsRow?.total_lifetime_earned ?? 0),
    withdrawn: Number(totalsRow?.total_lifetime_withdrawn ?? 0),
    liability: Number(totalsRow?.total_wallet_liability ?? 0),
  };

  // Fetch Binance Pay methods for duplicate detection
  const payoutMethods = await supabaseAdmin
    .from("payout_methods")
    .select("id, user_id, binance_pay_id")
    .eq("method_type", "binance_pay")
    .not("binance_pay_id", "is", null);

  // Build a map of Binance Pay IDs to count how many users use each one
  const binancePayIdCounts = new Map<string, number>();
  for (const method of payoutMethods.data ?? []) {
    const normalized = method.binance_pay_id?.trim().toLowerCase();
    if (normalized) {
      binancePayIdCounts.set(normalized, (binancePayIdCounts.get(normalized) ?? 0) + 1);
    }
  }

  // Build a set of payout_method IDs that have duplicate Binance Pay IDs
  const duplicateBinancePayMethodIds = new Set<string>();
  for (const method of payoutMethods.data ?? []) {
    const normalized = method.binance_pay_id?.trim().toLowerCase();
    if (normalized && (binancePayIdCounts.get(normalized) ?? 0) > 1) {
      duplicateBinancePayMethodIds.add(method.id);
    }
  }

  return { totals, duplicateBinancePayMethodIds };
}

type AdminListUsersInput = {
  search?: string;
  flaggedOnly?: boolean;
  suspiciousOnly?: boolean;
  page?: number;
};

export async function adminListUsersImpl(input: AdminListUsersInput) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = 25;
  const offset = (page - 1) * pageSize;

  // For suspicious filter, we need custom logic
  if (input.suspiciousOnly) {
    // Suspicious users are: flagged OR sharing device_id OR account <3 days with earnings
    const threeDaysAgo = new Date();
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);

    // Get all users and filter in memory (not ideal for scale, but works for now)
    let query = supabaseAdmin
      .from("profiles")
      .select(
        "id, name, email, phone, device_id, is_flagged, wallet_balance, held_balance, lifetime_earned, lifetime_withdrawn, referral_code, created_at",
      )
      .order("created_at", { ascending: false });

    if (input.search && input.search.trim()) {
      const term = `%${input.search.trim()}%`;
      query = query.or(
        `email.ilike.${term},name.ilike.${term},referral_code.ilike.${term},device_id.ilike.${term}`,
      );
    }

    const result = await query;
    const allUsers = result.data ?? [];

    // Count device duplicates
    const deviceIdCounts = new Map<string, number>();
    for (const user of allUsers) {
      if (user.device_id && user.device_id !== "" && user.device_id !== "server") {
        deviceIdCounts.set(user.device_id, (deviceIdCounts.get(user.device_id) || 0) + 1);
      }
    }

    // Filter suspicious users
    const suspicious = allUsers.filter(user => {
      // Flagged users
      if (user.is_flagged) return true;

      // Sharing device with others
      if (user.device_id && user.device_id !== "" && user.device_id !== "server") {
        if ((deviceIdCounts.get(user.device_id) || 0) > 1) return true;
      }

      // Account <3 days old with earnings
      const accountAge = new Date(user.created_at);
      if (accountAge >= threeDaysAgo && user.lifetime_earned > 0) {
        return true;
      }

      return false;
    });

    // Paginate the filtered results
    const total = suspicious.length;
    const paginatedUsers = suspicious.slice(offset, offset + pageSize);

    return {
      users: paginatedUsers,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  let query = supabaseAdmin
    .from("profiles")
    .select(
      "id, name, email, phone, device_id, is_flagged, wallet_balance, held_balance, lifetime_earned, lifetime_withdrawn, referral_code, created_at",
      { count: "exact" },
    );

  // Apply filters
  if (input.flaggedOnly) {
    query = query.eq("is_flagged", true);
  }

  if (input.search && input.search.trim()) {
    const term = `%${input.search.trim()}%`;
    query = query.or(
      `email.ilike.${term},name.ilike.${term},referral_code.ilike.${term},device_id.ilike.${term}`,
    );
  }

  // Paginate
  query = query.order("created_at", { ascending: false }).range(offset, offset + pageSize - 1);

  const result = await query;

  return {
    users: result.data ?? [],
    total: result.count ?? 0,
    page,
    pageSize,
    totalPages: Math.ceil((result.count ?? 0) / pageSize),
  };
}

type AdminListWithdrawalsInput = {
  status?: "pending" | "approved" | "rejected" | "all";
  page?: number;
};

export async function adminListWithdrawalsImpl(input: AdminListWithdrawalsInput) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = 25;
  const offset = (page - 1) * pageSize;

  let query = supabaseAdmin.from("withdrawal_requests").select("*", { count: "exact" });

  // Filter by status
  if (input.status && input.status !== "all") {
    query = query.eq("status", input.status);
  }

  // Sort: pending first, then by created_at desc
  query = query
    .order("status", { ascending: true }) // "pending" comes before "approved"/"rejected"
    .order("created_at", { ascending: false })
    .range(offset, offset + pageSize - 1);

  const result = await query;

  // Fetch user profiles for the withdrawals on this page
  const userIds = [...new Set((result.data ?? []).map((w) => w.user_id))];
  const profiles = await supabaseAdmin
    .from("profiles")
    .select("id, name, email, wallet_balance, held_balance")
    .in("id", userIds);
  const byId = new Map((profiles.data ?? []).map((p) => [p.id, p]));

  // Fetch Binance Pay duplicate info
  const payoutMethodIds = (result.data ?? [])
    .filter((w) => w.payout_method_id)
    .map((w) => w.payout_method_id!);

  const payoutMethods = await supabaseAdmin
    .from("payout_methods")
    .select("id, binance_pay_id")
    .eq("method_type", "binance_pay")
    .in("id", payoutMethodIds);

  const binancePayIdCounts = new Map<string, number>();
  const allBinanceMethods = await supabaseAdmin
    .from("payout_methods")
    .select("id, binance_pay_id")
    .eq("method_type", "binance_pay")
    .not("binance_pay_id", "is", null);

  for (const method of allBinanceMethods.data ?? []) {
    const normalized = method.binance_pay_id?.trim().toLowerCase();
    if (normalized) {
      binancePayIdCounts.set(normalized, (binancePayIdCounts.get(normalized) ?? 0) + 1);
    }
  }

  const duplicateBinancePayMethodIds = new Set<string>();
  for (const method of payoutMethods.data ?? []) {
    const normalized = method.binance_pay_id?.trim().toLowerCase();
    if (normalized && (binancePayIdCounts.get(normalized) ?? 0) > 1) {
      duplicateBinancePayMethodIds.add(method.id);
    }
  }

  // Get counts for badge display
  const pendingCount = await supabaseAdmin
    .from("withdrawal_requests")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");

  return {
    withdrawals: (result.data ?? []).map((w) => ({
      ...w,
      user: byId.get(w.user_id) ?? null,
      balanceWarning: withdrawalBalanceWarning(w.status, Number(w.amount), byId.get(w.user_id)?.wallet_balance),
      hasDuplicateBinancePay:
        w.method_type === "binance_pay" &&
        w.payout_method_id &&
        duplicateBinancePayMethodIds.has(w.payout_method_id),
    })),
    total: result.count ?? 0,
    page,
    pageSize,
    totalPages: Math.ceil((result.count ?? 0) / pageSize),
    pendingCount: pendingCount.count ?? 0,
  };
}

/**
 * Admin approval warning. A pending withdrawal only HOLDS funds (held_balance); wallet_balance is
 * debited when it is settled. If a later reversal/chargeback (or anything else) pushed
 * wallet_balance below the amount, approving would pay out money the user no longer has.
 */
export type WithdrawalBalanceWarning = {
  kind: "negative" | "insufficient";
  walletBalance: number;
  /** How much the wallet is short of the withdrawal amount. */
  shortBy: number;
} | null;
export function withdrawalBalanceWarning(
  status: string,
  amount: number,
  walletBalance: number | string | null | undefined,
): WithdrawalBalanceWarning {
  if (status !== "pending" || walletBalance == null) return null;
  const balance = Number(walletBalance);
  if (!Number.isFinite(balance) || !Number.isFinite(amount)) return null;
  if (balance < 0) return { kind: "negative", walletBalance: balance, shortBy: Math.round((amount - balance) * 100) / 100 };
  if (balance < amount) return { kind: "insufficient", walletBalance: balance, shortBy: Math.round((amount - balance) * 100) / 100 };
  return null;
}
type AdminListClaimsInput = {
  status?: "pending" | "approved" | "rejected" | "all";
  page?: number;
};

export async function adminListClaimsImpl(input: AdminListClaimsInput) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = 25;
  const offset = (page - 1) * pageSize;

  let query = supabaseAdmin
    .from("offer_claims")
    .select("*, offers:offer_id(title, is_limited_deal, deal_group_id, payout_mode)", {
      count: "exact",
    });

  // Only show claims with proof (actual review requests), exclude "started" claims
  query = query.not("proof_url", "is", null);

  // Filter by status
  if (input.status && input.status !== "all") {
    query = query.eq("status", input.status);
  }

  // Sort: pending first, then by created_at desc
  query = query
    .order("status", { ascending: true })
    .order("created_at", { ascending: false })
    .range(offset, offset + pageSize - 1);

  const result = await query;

  // Fetch user profiles
  const userIds = [...new Set((result.data ?? []).map((c) => c.user_id))];
  const profiles = await supabaseAdmin
    .from("profiles")
    .select("id, name, email")
    .in("id", userIds);

  const byId = new Map((profiles.data ?? []).map((p) => [p.id, p]));

  // Get pending count for badge
  const pendingCount = await supabaseAdmin
    .from("offer_claims")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending")
    .not("proof_url", "is", null);

  return {
    claims: (result.data ?? []).map((c) => ({ ...c, user: byId.get(c.user_id) ?? null })),
    total: result.count ?? 0,
    page,
    pageSize,
    totalPages: Math.ceil((result.count ?? 0) / pageSize),
    pendingCount: pendingCount.count ?? 0,
  };
}

type AdminListTicketsInput = {
  status?: "open" | "resolved" | "all";
  page?: number;
};

export async function adminListTicketsImpl(input: AdminListTicketsInput) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = 25;
  const offset = (page - 1) * pageSize;

  let query = supabaseAdmin.from("support_tickets").select("*", { count: "exact" });

  // Filter by status
  if (input.status === "open") {
    query = query.neq("status", "resolved");
  } else if (input.status === "resolved") {
    query = query.eq("status", "resolved");
  }

  // Sort: open first, then by created_at desc
  query = query
    .order("status", { ascending: true })
    .order("created_at", { ascending: false })
    .range(offset, offset + pageSize - 1);

  const result = await query;

  // Fetch user profiles
  const userIds = [...new Set((result.data ?? []).map((t) => t.user_id))];
  const profiles = await supabaseAdmin
    .from("profiles")
    .select("id, name, email")
    .in("id", userIds);

  const byId = new Map((profiles.data ?? []).map((p) => [p.id, p]));

  // Get open count for badge
  const openCount = await supabaseAdmin
    .from("support_tickets")
    .select("id", { count: "exact", head: true })
    .neq("status", "resolved");

  return {
    tickets: (result.data ?? []).map((t) => ({ ...t, user: byId.get(t.user_id) ?? null })),
    total: result.count ?? 0,
    page,
    pageSize,
    totalPages: Math.ceil((result.count ?? 0) / pageSize),
    openCount: openCount.count ?? 0,
  };
}

/**
 * Transfer earnings from wallet to Campaign Balance (one-way).
 * Uses the authenticated user ID from context (never from request body).
 * Generates idempotency key per form submit to prevent double debits.
 */
export async function transferEarningsToAdvertiserImpl(
  userId: string,
  amount: number,
  idempotencyKey: string,
): Promise<{ walletBalance: number; depositBalance: number; transferred: boolean }> {
  try {
    const { data, error } = await supabaseAdmin.rpc("earner_to_advertiser_transfer", {
      p_user_id: userId,
      p_amount: amount,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      // Map database errors to friendly messages
      const code = error.code || error.message;

      if (code.includes("TRANSFER_BELOW_MINIMUM")) {
        throw new Error("Minimum transfer amount is $5.00");
      }

      if (code.includes("TRANSFER_INVALID_AMOUNT")) {
        throw new Error("Amount must have at most two decimal places");
      }

      if (code.includes("TRANSFER_INSUFFICIENT_BALANCE")) {
        const detail = error.details || "";
        const match = detail.match(/Available: ([\d.]+)/);
        const available = match ? match[1] : "0";
        throw new Error(`Insufficient balance. Available: $${available}`);
      }

      if (
        code.includes("TRANSFER_NO_ADVERTISER_ACCOUNT") ||
        code.includes("TRANSFER_ADVERTISER_NOT_ACTIVE")
      ) {
        throw new Error(
          "You need an active advertiser account. Please complete advertiser onboarding first.",
        );
      }

      if (code.includes("TRANSFER_LEDGER_CONFLICT")) {
        throw new Error("Transfer conflict. Please try again.");
      }

      // Generic error for anything else
      console.error("[transfer] Unexpected error:", error);
      throw new Error("Transfer failed. Please try again later.");
    }

    if (!data) {
      throw new Error("Transfer failed: no response from database");
    }

    return {
      walletBalance: Number(data.wallet_balance ?? 0),
      depositBalance: Number(data.deposit_balance ?? 0),
      transferred: Boolean(data.transferred),
    };
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error("Transfer failed");
  }
}


// ============================================================================
// WALLET ADJUSTMENT REQUESTS (>$100 requires 2-admin approval)
// ============================================================================

export async function createAdjustmentRequestImpl(
  adminId: string,
  userId: string,
  amount: number,
  reason: string,
) {
  if (Math.abs(amount) <= 100) {
    throw new Error("Amounts up to $100 are applied immediately. Use adminAdjustWallet instead.");
  }

  const { data, error } = await supabaseAdmin
    .from("adjustment_requests")
    .insert({
      user_id: userId,
      amount,
      reason,
      requested_by: adminId,
      status: "pending",
    })
    .select("*")
    .single();

  if (error) throw new Error("Could not create adjustment request.");

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "adjustment_request_create",
    targetType: "adjustment_request",
    targetId: data.id,
    after: { user_id: userId, amount, reason, status: "pending" },
    note: reason,
  });

  return data;
}

export async function listAdjustmentRequestsImpl(status?: "pending" | "approved" | "rejected") {
  let query = supabaseAdmin
    .from("adjustment_requests")
    .select(
      `
      *,
      user:profiles!adjustment_requests_user_id_fkey(id, name, email, wallet_balance),
      requester:profiles!adjustment_requests_requested_by_fkey(id, name, email),
      approver:profiles!adjustment_requests_approved_by_fkey(id, name, email)
    `,
    )
    .order("created_at", { ascending: false });

  if (status) {
    query = query.eq("status", status);
  }

  const { data, error } = await query;
  if (error) {
    console.error("[adjustment-requests] Error fetching:", error);
    throw new Error("Could not fetch adjustment requests.");
  }

  return {
    requests: data ?? [],
    page: 1,
    totalPages: 1,
    total: (data ?? []).length,
  };
}

export async function approveAdjustmentRequestImpl(
  approverId: string,
  requestId: string,
  note?: string,
) {
  // Fetch the request
  const request = await supabaseAdmin
    .from("adjustment_requests")
    .select("*")
    .eq("id", requestId)
    .single();

  if (request.error || !request.data) throw new Error("Request not found.");
  if (request.data.status !== "pending") throw new Error("Request already processed.");

  // Verify requester != approver
  if (request.data.requested_by === approverId) {
    throw new Error("You cannot approve your own adjustment request.");
  }

  // Apply the wallet adjustment
  await adminAdjustWalletImpl(
    approverId,
    request.data.user_id,
    Number(request.data.amount),
    request.data.reason,
  );

  // Update request status
  await supabaseAdmin
    .from("adjustment_requests")
    .update({
      status: "approved",
      approved_by: approverId,
      approval_note: note ?? null,
      decided_at: new Date().toISOString(),
    })
    .eq("id", requestId);

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId: approverId,
    action: "adjustment_request_approve",
    targetType: "adjustment_request",
    targetId: requestId,
    before: { status: "pending" },
    after: { status: "approved", amount: request.data.amount },
    note: note || undefined,
  });

  return { ok: true };
}

export async function rejectAdjustmentRequestImpl(
  approverId: string,
  requestId: string,
  note: string,
) {
  // Fetch the request
  const request = await supabaseAdmin
    .from("adjustment_requests")
    .select("*")
    .eq("id", requestId)
    .single();

  if (request.error || !request.data) throw new Error("Request not found.");
  if (request.data.status !== "pending") throw new Error("Request already processed.");

  // Verify requester != approver (even for rejection, to prevent gaming)
  if (request.data.requested_by === approverId) {
    throw new Error("You cannot reject your own adjustment request.");
  }

  // Update request status
  await supabaseAdmin
    .from("adjustment_requests")
    .update({
      status: "rejected",
      approved_by: approverId,
      approval_note: note,
      decided_at: new Date().toISOString(),
    })
    .eq("id", requestId);

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId: approverId,
    action: "adjustment_request_reject",
    targetType: "adjustment_request",
    targetId: requestId,
    before: { status: "pending" },
    after: { status: "rejected" },
    note,
  });

  return { ok: true };
}

// ============================================================================
// AUDIT LOG
// ============================================================================

export async function adminListAuditLogsImpl(params: {
  adminId?: string;
  action?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
}) {
  const { data, error } = await supabaseAdmin.rpc("admin_list_audit_logs", {
    p_admin_id: params.adminId ?? null,
    p_action: params.action ?? null,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
    p_page: params.page ?? 1,
    p_page_size: 25,
  });

  if (error) {
    console.error("[audit] Failed to list audit logs", error);
    throw new Error("Could not fetch audit logs.");
  }

  const logs = (data ?? []) as Array<{
    id: string;
    admin_id: string;
    admin_email: string;
    action: string;
    target_type: string | null;
    target_id: string | null;
    before: any;
    after: any;
    note: string | null;
    created_at: string;
    total_count: number;
  }>;
  
  const totalCount = logs[0]?.total_count ?? 0;
  const page = params.page ?? 1;
  const pageSize = 25;

  return {
    logs: logs.map((log: any) => ({
      id: log.id,
      adminId: log.admin_id,
      adminEmail: log.admin_email,
      action: log.action,
      targetType: log.target_type,
      targetId: log.target_id,
      before: log.before,
      after: log.after,
      note: log.note,
      createdAt: log.created_at,
    })),
    total: totalCount,
    page,
    pageSize,
    totalPages: Math.ceil(totalCount / pageSize),
  };
}

// ============================================================================
// FRAUD SIGNALS (for payout cards)
// ============================================================================

export async function getWithdrawalFraudSignalsImpl(withdrawalId: string) {
  // Fetch withdrawal with user info
  const withdrawal = await supabaseAdmin
    .from("withdrawal_requests")
    .select("*, profiles!inner(id, created_at, lifetime_earned, is_flagged, device_id)")
    .eq("id", withdrawalId)
    .single();

  if (withdrawal.error || !withdrawal.data) {
    return null;
  }

  const user = withdrawal.data.profiles as unknown as {
    id: string;
    created_at: string;
    lifetime_earned: number;
    is_flagged: boolean;
    device_id: string | null;
  };

  // Call fraud detection helper functions via supabaseAdmin
  const accountAgeDays = await supabaseAdmin.rpc("account_age_days", {
    p_user_id: user.id,
  });

  const approvedWithdrawals = await supabaseAdmin.rpc("count_approved_withdrawals", {
    p_user_id: user.id,
  });

  let deviceDuplicates = 0;
  if (user.device_id && user.device_id !== "" && user.device_id !== "server") {
    const deviceDuplicatesResult = await supabaseAdmin.rpc("count_device_duplicates", {
      p_device_id: user.device_id,
    });
    deviceDuplicates = Number(deviceDuplicatesResult.data) ?? 0;
  }

  const accountAge = Number(accountAgeDays.data) ?? 0;
  const approvedCount = Number(approvedWithdrawals.data) ?? 0;

  // Determine risk level
  let riskLevel: "low" | "medium" | "high" = "low";

  // High risk: new account (<3 days) with first withdrawal OR device duplicates >= 2 OR flagged
  if (
    (accountAge < 3 && approvedCount === 0) ||
    deviceDuplicates >= 2 ||
    user.is_flagged
  ) {
    riskLevel = "high";
  }
  // Medium risk: account age < 7 days OR has duplicate Binance Pay
  else if (accountAge < 7) {
    riskLevel = "medium";
  }

  return {
    accountAgeDays: accountAge,
    lifetimeEarned: Number(user.lifetime_earned),
    approvedWithdrawalsCount: approvedCount,
    isFlagged: user.is_flagged,
    deviceDuplicatesCount: deviceDuplicates,
    riskLevel,
  };
}

// ============================================================================
// USERS WITH SAME DEVICE
// ============================================================================

export async function getUsersWithSameDeviceImpl(deviceId: string) {
  if (!deviceId || deviceId === "" || deviceId === "server") {
    return [];
  }

  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("id, name, email, wallet_balance, is_flagged, created_at")
    .eq("device_id", deviceId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[users] Failed to fetch users with same device", error);
    throw new Error("Could not fetch users with same device.");
  }

  return data ?? [];
}

// ============================================================================
// STAFF ROLE MANAGEMENT (admin only)
// ============================================================================

export async function assignRoleImpl(adminId: string, userEmail: string, role: string) {
  // Find user by email
  const user = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("email", userEmail)
    .maybeSingle();

  if (!user.data) throw new Error(`User not found: ${userEmail}`);

  // Check if role already exists
  const existing = await supabaseAdmin
    .from("user_roles")
    .select("*")
    .eq("user_id", user.data.id)
    .eq("role", role)
    .maybeSingle();

  if (existing.data) throw new Error("User already has this role.");

  // Insert role
  await supabaseAdmin.from("user_roles").insert({
    user_id: user.data.id,
    role,
  });

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "role_assign",
    targetType: "user",
    targetId: user.data.id,
    after: { email: userEmail, role },
    note: `Assigned ${role} to ${userEmail}`,
  });

  return { ok: true };
}

export async function removeRoleImpl(
  adminId: string,
  targetUserId: string,
  role: string,
) {
  // Prevent admin from removing their own admin role
  if (targetUserId === adminId && role === "admin") {
    throw new Error("You cannot remove your own admin role.");
  }

  // Get user email for logging
  const user = await supabaseAdmin
    .from("profiles")
    .select("email")
    .eq("id", targetUserId)
    .maybeSingle();

  // Delete role
  const { error } = await supabaseAdmin
    .from("user_roles")
    .delete()
    .eq("user_id", targetUserId)
    .eq("role", role);

  if (error) throw new Error("Could not remove role.");

  // Log admin action
  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "role_remove",
    targetType: "user",
    targetId: targetUserId,
    before: { email: user.data?.email, role },
    note: `Removed ${role} from ${user.data?.email || targetUserId}`,
  });

  return { ok: true };
}

export async function listStaffImpl() {
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select(
      `
      *,
      profiles!inner(id, email, name)
    `,
    )
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[staff] Failed to list staff", error);
    throw new Error("Could not fetch staff list.");
  }

  // Group by user
  const staffMap = new Map<
    string,
    {
      userId: string;
      email: string;
      name: string | null;
      roles: Array<{ role: string; assignedAt: string }>;
    }
  >();

  for (const row of data ?? []) {
    const profile = row.profiles as unknown as { id: string; email: string; name: string | null };
    if (!staffMap.has(profile.id)) {
      staffMap.set(profile.id, {
        userId: profile.id,
        email: profile.email,
        name: profile.name,
        roles: [],
      });
    }
    staffMap.get(profile.id)!.roles.push({
      role: row.role,
      assignedAt: row.created_at,
    });
  }

  return {
    staff: Array.from(staffMap.values()),
  };
}

// ============================================================================
// QUICK REPLIES for ticket responses
// ============================================================================

export async function listQuickRepliesImpl(adminId: string) {
  const { data, error } = await supabaseAdmin
    .from("admin_quick_replies")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[quick-replies] Failed to list", error);
    throw new Error("Could not fetch quick replies.");
  }

  return (data ?? []) as Array<{
    id: string;
    title: string;
    content: string;
    created_by: string;
    created_at: string;
    updated_at: string;
  }>;
}

export async function createQuickReplyImpl(
  adminId: string,
  title: string,
  content: string,
) {
  const { data, error } = await supabaseAdmin
    .from("admin_quick_replies")
    .insert({
      title,
      content,
      created_by: adminId,
    })
    .select()
    .single();

  if (error) {
    console.error("[quick-replies] Failed to create", error);
    throw new Error("Could not create quick reply.");
  }

  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "quick_reply_create",
    targetType: "quick_reply",
    targetId: data.id,
    after: { title, content },
    note: `Created quick reply: ${title}`,
  });

  return data;
}

export async function updateQuickReplyImpl(
  adminId: string,
  replyId: string,
  title: string,
  content: string,
) {
  // Fetch the old data and check ownership
  const oldReply = await supabaseAdmin
    .from("admin_quick_replies")
    .select("*")
    .eq("id", replyId)
    .single();

  if (oldReply.error || !oldReply.data) {
    console.error("[quick-replies] Reply not found", oldReply.error);
    throw new Error("Quick reply not found.");
  }

  // Staff can only edit their own replies
  if (oldReply.data.created_by !== adminId) {
    throw new Error("You can only edit your own quick replies.");
  }

  const { data, error } = await supabaseAdmin
    .from("admin_quick_replies")
    .update({
      title,
      content,
      updated_at: new Date().toISOString(),
    })
    .eq("id", replyId)
    .select()
    .single();

  if (error) {
    console.error("[quick-replies] Failed to update", error);
    throw new Error("Could not update quick reply.");
  }

  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "quick_reply_update",
    targetType: "quick_reply",
    targetId: replyId,
    before: { title: oldReply.data.title, content: oldReply.data.content },
    after: { title, content },
    note: `Updated quick reply: ${title}`,
  });

  return data;
}

export async function deleteQuickReplyImpl(adminId: string, replyId: string) {
  // Fetch the reply data and check ownership
  const oldReply = await supabaseAdmin
    .from("admin_quick_replies")
    .select("*")
    .eq("id", replyId)
    .single();

  if (oldReply.error || !oldReply.data) {
    console.error("[quick-replies] Reply not found", oldReply.error);
    throw new Error("Quick reply not found.");
  }

  // Check if user is admin (can delete any) or if they own this reply
  const { getUserRoles } = await import("./admin-audit.server");
  const roles = await getUserRoles(adminId);
  const isAdmin = roles.includes("admin");

  if (!isAdmin && oldReply.data.created_by !== adminId) {
    throw new Error("You can only delete your own quick replies. Admins can delete any.");
  }

  const { error } = await supabaseAdmin
    .from("admin_quick_replies")
    .delete()
    .eq("id", replyId);

  if (error) {
    console.error("[quick-replies] Failed to delete", error);
    throw new Error("Could not delete quick reply.");
  }

  const { logAdminAction } = await import("./admin-audit.server");
  await logAdminAction({
    adminId,
    action: "quick_reply_delete",
    targetType: "quick_reply",
    targetId: replyId,
    before: { title: oldReply.data.title, content: oldReply.data.content },
    note: `Deleted quick reply: ${oldReply.data.title}`,
  });

  return { ok: true };
}

// ============================================================================
// DASHBOARD ANALYTICS
// ============================================================================

export async function getDashboardSignupsImpl(days: number) {
  const { data, error } = await supabaseAdmin.rpc("admin_daily_signups", {
    p_days: days,
  });

  if (error) {
    console.error("[dashboard] Failed to fetch signups", error);
    throw new Error("Could not fetch signup data.");
  }

  return (data ?? []) as Array<{
    signup_date: string;
    google_signups: number;
    email_signups: number;
    total_signups: number;
  }>;
}

export async function getDashboardActiveUsersImpl(days: number) {
  const { data, error } = await supabaseAdmin.rpc("admin_daily_active_users", {
    p_days: days,
  });

  if (error) {
    console.error("[dashboard] Failed to fetch active users", error);
    throw new Error("Could not fetch active users data.");
  }

  return (data ?? []) as Array<{
    activity_date: string;
    active_users: number;
  }>;
}

export async function getDashboardRevenuePayoutImpl(days: number) {
  const { data, error } = await supabaseAdmin.rpc("admin_daily_revenue_payout", {
    p_days: days,
  });

  if (error) {
    console.error("[dashboard] Failed to fetch revenue/payout", error);
    throw new Error("Could not fetch revenue/payout data.");
  }

  return (data ?? []) as Array<{
    transaction_date: string;
    revenue: number;
    payout: number;
    net_profit: number;
  }>;
}

export async function getDashboardTopOffersImpl(days: number) {
  const { data, error } = await supabaseAdmin.rpc("admin_top_offers_by_completions", {
    p_days: days,
    p_limit: 10,
  });

  if (error) {
    console.error("[dashboard] Failed to fetch top offers", error);
    throw new Error("Could not fetch top offers data.");
  }

  return (data ?? []) as Array<{
    offer_id: string;
    offer_title: string;
    offer_image_url: string | null;
    completion_count: number;
    total_reward_paid: number;
    approval_rate: number;
  }>;
}

export async function getUserDetailImpl(userId: string) {
  const { data, error } = await supabaseAdmin.rpc("admin_user_detail", {
    p_user_id: userId,
  });

  if (error) {
    console.error("[user-detail] Failed to fetch user detail", error);
    throw new Error("Could not fetch user detail.");
  }

  return data as {
    profile: {
      id: string;
      email: string;
      name: string | null;
      created_at: string;
      wallet_balance: number;
      lifetime_earned: number;
      is_flagged: boolean;
      device_id: string | null;
      referral_code: string;
      referred_by: string | null;
    };
    wallet_transactions: Array<{
      id: string;
      amount: number;
      transaction_type: string;
      description: string;
      created_at: string;
      reference_id: string | null;
    }>;
    offer_claims: Array<{
      id: string;
      offer_id: string;
      offer_title: string;
      status: string;
      reward_amount: number;
      created_at: string;
      admin_note: string | null;
    }>;
    referral_stats: {
      total_referrals: number;
      active_referrals: number;
      total_earned_from_referrals: number;
    };
    payout_methods: Array<{
      id: string;
      method_type: string;
      label: string;
      last_4_digits: string | null;
      created_at: string;
    }>;
    device_info: {
      device_id: string | null;
      duplicate_count: number;
    };
  };
}

export async function getUserAuditLogImpl(userId: string) {
  const { data, error } = await supabaseAdmin.rpc("admin_user_audit_log", {
    p_user_id: userId,
    p_limit: 50,
  });

  if (error) {
    console.error("[user-audit] Failed to fetch user audit log", error);
    throw new Error("Could not fetch user audit log.");
  }

  return (data ?? []) as Array<{
    id: string;
    admin_id: string;
    admin_email: string;
    action: string;
    target_type: string;
    target_id: string;
    before: any;
    after: any;
    note: string;
    created_at: string;
  }>;
}


// ============================================================================
// Admin Broadcast Notifications
// ============================================================================

export async function sendBroadcastNotificationImpl(ctx: RequestContext, data: {
  title: string;
  message: string;
  activeOnly: boolean;
}) {
  const supabase = await authServiceClient(ctx);
  const user = await requireUser(supabase);
  await requireRole(user, ["admin"]);

  const { data: result, error } = await supabase.rpc("admin_send_broadcast", {
    p_admin_id: user.id,
    p_title: data.title,
    p_message: data.message,
    p_active_only: data.activeOnly,
  });

  if (error) throw new Error(error.message);
  
  return result as { success: boolean; sent_count: number; error?: string; audit_id?: string };
}

// ============================================================================
// Maintenance Mode
// ============================================================================

export async function setMaintenanceModeImpl(ctx: RequestContext, data: {
  enabled: boolean;
  message?: string;
}) {
  const supabase = await authServiceClient(ctx);
  const user = await requireUser(supabase);
  await requireRole(user, ["admin"]);

  const { data: result, error } = await supabase.rpc("admin_set_maintenance_mode", {
    p_admin_id: user.id,
    p_enabled: data.enabled,
    p_message: data.message || null,
  });

  if (error) throw new Error(error.message);
  
  return result as { success: boolean; enabled: boolean; audit_id: string };
}

export async function getMaintenanceStatusImpl(ctx: RequestContext) {
  const supabase = await authServiceClient(ctx);

  const { data: result, error } = await supabase.rpc("get_maintenance_status");

  if (error) throw new Error(error.message);
  
  return result as { enabled: boolean; message?: string };
}

// Public maintenance check (no auth required)
export async function checkMaintenanceStatusImpl(ctx: RequestContext) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: result } = await supabaseAdmin.rpc("get_maintenance_status");
    return (result as { enabled: boolean; message?: string }) || { enabled: false, message: "" };
  } catch (error) {
    // FAIL OPEN: if status call errors, return enabled=false
    console.error("Maintenance status check failed:", error);
    return { enabled: false, message: "" };
  }
}

// Check if ads are enabled globally
let _adsEnabledCache: { value: boolean; expires: number } | null = null;
export async function areAdsEnabledImpl(): Promise<boolean> {
  // Cached 60 s per instance (global flag, read on many requests).
  if (_adsEnabledCache && _adsEnabledCache.expires > Date.now()) return _adsEnabledCache.value;
  const value = await loadAdsEnabled();
  _adsEnabledCache = { value, expires: Date.now() + 60_000 };
  return value;
}
async function loadAdsEnabled(): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", "ads_enabled")
      .maybeSingle();
    return (data?.value as { enabled?: boolean })?.enabled ?? false;
  } catch (error) {
    // FAIL SAFE: if check errors, return false (ads disabled)
    console.error("Ads enabled check failed:", error);
    return false;
  }
}

// ============================================================================
// CSV Exports
// ============================================================================

export async function exportUsersCsvImpl(ctx: RequestContext, data: {
  flaggedOnly?: boolean;
  activeOnly?: boolean;
}) {
  const supabase = await authServiceClient(ctx);
  const user = await requireUser(supabase);
  await requireRole(user, ["admin"]);

  const { data: result, error } = await supabase.rpc("admin_export_users_csv", {
    p_admin_id: user.id,
    p_flagged_only: data.flaggedOnly || false,
    p_active_only: data.activeOnly || false,
  });

  if (error) throw new Error(error.message);
  
  return result as Array<{
    id: string;
    email: string;
    name: string;
    referral_code: string;
    wallet_balance: number;
    held_balance: number;
    lifetime_earned: number;
    lifetime_withdrawn: number;
    is_flagged: boolean;
    created_at: string;
  }>;
}

export async function exportTransactionsCsvImpl(ctx: RequestContext, data: {
  userId?: string;
  days?: number;
}) {
  const supabase = await authServiceClient(ctx);
  const user = await requireUser(supabase);
  await requireRole(user, ["admin"]);

  const { data: result, error } = await supabase.rpc("admin_export_transactions_csv", {
    p_admin_id: user.id,
    p_user_id: data.userId || null,
    p_days: data.days || 30,
  });

  if (error) throw new Error(error.message);
  
  return result as Array<{
    id: string;
    user_id: string;
    user_email: string;
    amount: number;
    kind: string;
    source: string;
    status: string;
    description: string;
    created_at: string;
  }>;
}

export async function exportPayoutsCsvImpl(ctx: RequestContext, data: {
  status?: string;
  days?: number;
}) {
  const supabase = await authServiceClient(ctx);
  const user = await requireUser(supabase);
  await requireRole(user, ["admin", "finance"]);

  const { data: result, error } = await supabase.rpc("admin_export_payouts_csv", {
    p_admin_id: user.id,
    p_status: data.status || null,
    p_days: data.days || 30,
  });

  if (error) throw new Error(error.message);
  
  return result as Array<{
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    amount: number;
    method_type: string;
    status: string;
    reference_id: string;
    transaction_hash: string;
    admin_note: string;
    created_at: string;
    updated_at: string;
  }>;
}

// ───────────────────────────────────────────────────────────────────────────────
// Task Referral System
// ───────────────────────────────────────────────────────────────────────────────

/**
 * Process task referral signup using the database RPC
 * Called from ensureProfileImpl after profile creation only for newly created profiles
 */
export async function processTaskReferralSignup(input: {
  userId: string;
  taskReferralCode: string;
  deviceId?: string | undefined;
  request?: any;
}): Promise<void> {
  const { userId, taskReferralCode, deviceId, request } = input;
  
  try {
    // Get country and IP from request using the existing geo detection
    const { detectCountryFromRequest, detectIpFromRequest } = await import("./offers/geo.server");
    const country = detectCountryFromRequest() || null;
    const ip = detectIpFromRequest() || null;

    // Check VPN status with proxycheck.io (never block signup)
    let vpnStatus: 'clean' | 'detected' | 'check_failed' = 'check_failed';
    
    if (ip && process.env.PROXYCHECK_API_KEY) {
      try {
        const response = await fetch(
          `https://proxycheck.io/v2/${ip}?key=${process.env.PROXYCHECK_API_KEY}&vpn=1&asn=1`,
          { method: "GET", signal: AbortSignal.timeout(5000) }
        );
        
        if (response.ok) {
          const result = await response.json();
          const ipData = result[ip];
          if (ipData && ipData.proxy !== undefined) {
            vpnStatus = ipData.proxy === "yes" ? 'detected' : 'clean';
          }
        }
      } catch (error) {
        // VPN check errors are silent, we just mark as check_failed
        console.warn("[task-referral] VPN check error:", error);
      }
    }

    // Call the database RPC with service role
    const { data, error } = await supabaseAdmin.rpc('register_task_referral', {
      p_friend_id: userId,
      p_code: taskReferralCode,
      p_country: country,
      p_ip: ip,
      p_device_id: deviceId || null,
      p_vpn_status: vpnStatus,
    });

    if (error) {
      console.error("[task-referral] RPC error:", error);
      return;
    }

    // Log the result (data contains the return value like 'registered', 'disabled', etc.)
    console.log(`[task-referral] Registration result for ${userId}: ${data}`);
  } catch (error) {
    // Task referral must never block user signup
    console.error("[task-referral] Signup processing failed:", error);
  }
}

/**
 * Generate a task referral link for a user
 */
export async function generateTaskReferralLink(userId: string, taskType: "tier1" | "all_countries"): Promise<string> {
  // Get user's referral_code from profile
  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("referral_code")
    .eq("id", userId)
    .single();
    
  if (!profile) {
    throw new Error("Profile not found");
  }
  
  // Format: T1-{referral_code} or AC-{referral_code}
  const prefix = taskType === "tier1" ? "T1" : "AC";
  const code = `${prefix}-${profile.referral_code}`;
  
  const baseUrl = process.env.VITE_SITE_URL || "https://cashgpt.in";
  return `${baseUrl}?tref=${code}`;
}

/**
 * Get task referral stats for a user
 * Computes from task_referral_signups: status 'paid' = completion
 */
export async function getTaskReferralStatsImpl(userId: string): Promise<{
  tier1: { signups: number; completions: number; earned: number };
  all_countries: { signups: number; completions: number; earned: number };
}> {
  const { data: signups } = await supabaseAdmin
    .from("task_referral_signups")
    .select("task_type, status, reward_paid_usd")
    .eq("referrer_id", userId);

  const stats = {
    tier1: { signups: 0, completions: 0, earned: 0 },
    all_countries: { signups: 0, completions: 0, earned: 0 },
  };

  if (signups) {
    for (const signup of signups) {
      const taskType = signup.task_type as "tier1" | "all_countries";
      
      // Count all signups
      stats[taskType].signups++;
      
      // Count paid signups as completions
      if (signup.status === "paid") {
        stats[taskType].completions++;
        stats[taskType].earned += signup.reward_paid_usd || 0;
      }
    }
  }

  return stats;
}

/**
 * Get list of friends who signed up via task referral (MASKED DATA ONLY)
 * Returns only public information - no IPs, device IDs, or VPN details
 * Computes from task_referral_signups: status 'paid' = completion
 */
export async function getTaskReferralFriendsImpl(userId: string): Promise<Array<{
  id: string;
  taskType: string;
  friendName: string;
  signupAt: string;
  status: string;
  rewardPaid?: number;
  completedAt?: string | null;
}>> {
  // Fetch signups without sensitive fields
  const { data: signups } = await supabaseAdmin
    .from("task_referral_signups")
    .select(`
      id,
      task_type,
      status,
      reward_paid_usd,
      created_at,
      paid_at,
      friend:profiles!task_referral_signups_friend_id_fkey(name)
    `)
    .eq("referrer_id", userId)
    .order("created_at", { ascending: false });

  if (!signups) return [];

  return signups.map((signup: any) => {
    return {
      id: signup.id,
      taskType: signup.task_type,
      friendName: signup.friend?.name || "Friend",
      signupAt: signup.created_at,
      status: signup.status,
      rewardPaid: signup.status === "paid" ? signup.reward_paid_usd : undefined,
      completedAt: signup.paid_at || null,
    };
  });
}

// ───────────────────────────────────────────────────────────────────────────────
// Admin: Task Referral Management
// ───────────────────────────────────────────────────────────────────────────────

/**
 * Update task referral configuration (admin only)
 * Only updates real columns from migration schema
 */
export async function adminUpdateTaskReferralConfigImpl(
  adminId: string,
  taskType: "tier1" | "all_countries",
  updates: {
    enabled?: boolean;
    title?: string;
    description?: string;
    reward_usd?: number;
    eligible_countries?: string[];
    require_vpn_check?: boolean;
    allowed_types?: string[];
    min_friend_earning_usd?: number;
    max_friends_per_user?: number | null;
    max_friends_per_day?: number | null;
    total_budget_usd?: number | null;
  },
): Promise<void> {
  const { data: admin } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", adminId)
    .single();

  if (!admin) {
    throw new Error("Admin not found");
  }

  const { error: updateError } = await supabaseAdmin
    .from("task_referral_config")
    .update(updates)
    .eq("task_type", taskType);

  if (updateError) {
    throw new Error(`Failed to update config: ${updateError.message}`);
  }

  // Log the change (audit table only has admin_id, action, details - no task_type column)
  await supabaseAdmin.from("task_referral_audit").insert({
    admin_id: adminId,
    action: "config_update",
    details: { task_type: taskType, updates },
  });
}

/**
 * List all task referral configs (admin only)
 */
export async function adminListTaskReferralConfigsImpl(adminId: string) {
  await assertAdmin(supabaseAdmin, adminId);

  const { data, error } = await supabaseAdmin
    .from("task_referral_config")
    .select("*")
    .order("task_type");

  if (error) throw new Error(`Failed to list configs: ${error.message}`);
  return data || [];
}

/**
 * List task referral signups with filters (admin only)
 */
export async function adminListTaskReferralSignupsImpl(
  adminId: string,
  filters: {
    taskType?: string;
    status?: string;
    search?: string;
    limit?: number;
  },
) {
  await assertAdmin(supabaseAdmin, adminId);

  let query = supabaseAdmin
    .from("task_referral_signups")
    .select(`
      id,
      referrer_id,
      friend_id,
      task_type,
      referral_code,
      signup_country,
      vpn_status,
      status,
      status_reason,
      completion_type,
      reward_paid_usd,
      created_at,
      qualified_at,
      paid_at,
      friend:profiles!task_referral_signups_friend_id_fkey(name)
    `)
    .order("created_at", { ascending: false })
    .limit(filters.limit || 100);

  if (filters.taskType && filters.taskType !== "all") {
    query = query.eq("task_type", filters.taskType);
  }

  if (filters.status && filters.status !== "all") {
    query = query.eq("status", filters.status);
  }

  const { data, error } = await query;
  if (error) throw new Error(`Failed to list signups: ${error.message}`);

  // Filter by search term on friend name or referral code (client-side filter after fetch)
  let results = data || [];
  if (filters.search) {
    const searchLower = filters.search.toLowerCase();
    results = results.filter((signup: any) => 
      signup.referral_code.toLowerCase().includes(searchLower) ||
      signup.friend?.name?.toLowerCase().includes(searchLower)
    );
  }

  return results.map((signup: any) => ({
    id: signup.id,
    referrerId: signup.referrer_id,
    friendId: signup.friend_id,
    friendUsername: signup.friend?.name || "Unknown",
    taskType: signup.task_type,
    referralCode: signup.referral_code,
    signupCountry: signup.signup_country,
    vpnStatus: signup.vpn_status,
    status: signup.status,
    statusReason: signup.status_reason,
    completionType: signup.completion_type,
    rewardPaidUsd: signup.reward_paid_usd,
    createdAt: signup.created_at,
    qualifiedAt: signup.qualified_at,
    paidAt: signup.paid_at,
  }));
}

/**
 * Get task referral audit log (admin only)
 */
export async function adminGetTaskReferralAuditImpl(adminId: string, params: {
  taskType?: string;
  action?: string;
  limit?: number;
}): Promise<Array<{
  id: string;
  adminId: string;
  adminName: string;
  action: string;
  taskType: string | null;
  signupId: string | null;
  details: any;
  createdAt: string;
}>> {
  const { data: admin } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", adminId)
    .single();

  if (!admin) {
    throw new Error("Admin not found");
  }

  let query = supabaseAdmin
    .from("task_referral_audit")
    .select(`
      id,
      admin_id,
      admin:profiles!task_referral_audit_admin_id_fkey(name),
      action,
      task_type,
      signup_id,
      details,
      created_at
    `)
    .order("created_at", { ascending: false });

  if (params.taskType) {
    query = query.eq("task_type", params.taskType);
  }

  if (params.action) {
    query = query.eq("action", params.action);
  }

  if (params.limit) {
    query = query.limit(params.limit);
  } else {
    query = query.limit(100);
  }

  const { data: logs, error } = await query;

  if (error) {
    throw new Error(`Failed to fetch audit log: ${error.message}`);
  }

  return (logs || []).map((log: any) => ({
    id: log.id,
    adminId: log.admin_id,
    adminName: log.admin?.name || "Admin",
    action: log.action,
    taskType: log.task_type,
    signupId: log.signup_id,
    details: log.details,
    createdAt: log.created_at,
  }));
}

/**
 * Override task referral payment status (admin only)
 * Calls admin_task_referral_action RPC with approve, reject, or reverse
 */
export async function adminOverrideTaskReferralImpl(
  adminId: string,
  signupId: string,
  action: "approve" | "reject" | "reverse",
  reason: string,
): Promise<{ result: string }> {
  const { data: admin } = await supabaseAdmin
    .from("profiles")
    .select("id")
    .eq("id", adminId)
    .single();

  if (!admin) {
    throw new Error("Admin not found");
  }

  // Call the RPC function
  const { data: result, error } = await supabaseAdmin.rpc("admin_task_referral_action", {
    p_admin_id: adminId,
    p_signup_id: signupId,
    p_action: action,
    p_reason: reason,
  });

  if (error) {
    throw new Error(`Admin action failed: ${error.message}`);
  }

  return { result: result || "unknown" };
}

/**
 * List special tasks (public.tasks) with counts_for_referral field
 */
export async function adminListSpecialTasksImpl(adminId: string) {
  await assertAdmin(supabaseAdmin, adminId);

  const { data, error } = await supabaseAdmin
    .from("tasks")
    .select("id, task_type, title, reward, counts_for_referral")
    .order("task_type");

  if (error) throw new Error(`Failed to list special tasks: ${error.message}`);
  return data || [];
}

/**
 * Update counts_for_referral for a special task
 */
export async function adminUpdateSpecialTaskCountsImpl(
  adminId: string,
  taskId: string,
  countsForReferral: boolean,
) {
  await assertAdmin(supabaseAdmin, adminId);

  const { data: task } = await supabaseAdmin
    .from("tasks")
    .select("task_type")
    .eq("id", taskId)
    .single();

  if (!task) throw new Error("Task not found");

  // Disallow for referral_* and offer_completion types
  if (task.task_type.startsWith("referral_") || task.task_type === "offer_completion") {
    throw new Error("Cannot enable counts_for_referral for referral_* or offer_completion task types");
  }

  const { error } = await supabaseAdmin
    .from("tasks")
    .update({ counts_for_referral: countsForReferral })
    .eq("id", taskId);

  if (error) throw new Error(`Failed to update task: ${error.message}`);

  // Audit log
  await supabaseAdmin.from("task_referral_audit").insert({
    admin_id: adminId,
    action: "update_special_task_counts",
    details: { task_id: taskId, counts_for_referral: countsForReferral },
  });

  return { success: true };
}

/**
 * List offer tasks with counts_for_referral field and computed eligibility
 */
export async function adminListOfferTasksImpl(adminId: string) {
  await assertAdmin(supabaseAdmin, adminId);

  const { data, error } = await supabaseAdmin
    .from("offer_tasks")
    .select(`
      id,
      offer_id,
      title_override,
      reward_amount,
      counts_for_referral,
      offers!inner(title)
    `)
    .order("created_at", { ascending: false });

  if (error) throw new Error(`Failed to list offer tasks: ${error.message}`);

  // For each offer task, compute whether Auto would count it
  const tasksWithCounts = await Promise.all(
    (data || []).map(async (task) => {
      const { data: autoCount } = await supabaseAdmin.rpc("task_referral_offer_task_counts", {
        p_offer_task_id: task.id,
      });

      return {
        ...task,
        auto_counts: autoCount ?? false,
      };
    }),
  );

  return tasksWithCounts;
}

/**
 * Update counts_for_referral for an offer task
 */
export async function adminUpdateOfferTaskCountsImpl(
  adminId: string,
  offerTaskId: string,
  countsForReferral: boolean | null, // null = Auto, true = Count, false = Don't count
) {
  await assertAdmin(supabaseAdmin, adminId);

  const { error } = await supabaseAdmin
    .from("offer_tasks")
    .update({ counts_for_referral: countsForReferral })
    .eq("id", offerTaskId);

  if (error) throw new Error(`Failed to update offer task: ${error.message}`);

  // Audit log
  await supabaseAdmin.from("task_referral_audit").insert({
    admin_id: adminId,
    action: "update_offer_task_counts",
    details: { offer_task_id: offerTaskId, counts_for_referral: countsForReferral },
  });

  return { success: true };
}
