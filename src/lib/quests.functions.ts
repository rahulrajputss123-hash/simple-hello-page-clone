import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withServerTiming } from "@/lib/server-timing-middleware";
import { LOCKER_MAX_URLS, SHORTLINK_MAX_STEPS } from "./coinquest";

const shortlinkStepSchema = z.object({
  network: z.string().trim().min(1).max(60),
  url: z.string().trim().url().max(2000),
});

const questFormSchema = z
  .object({
    id: z.string().uuid().optional(),
    key: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[a-z0-9_-]+$/i, "Key must be alphanumeric / _ / -"),
    label: z.string().trim().min(1).max(60),
    icon: z.string().trim().max(2000).default("gift"),
    questType: z
      .enum([
        "ads",
        "shortlink",
        "locker",
        "checkin",
        "network",
        "survey",
        "feed_ptc",
        "feed_shortlink",
        "feed_article",
        "timed_ptc",
        "active_time",
      ])
      .default("ads"),
    adsRequired: z.number().int().min(0).max(500).default(0),
    rewardAmount: z.number().min(0).max(10000).default(0),
    // Step rewards: immediate credit per step (shortlink/locker/checkin only)
    stepReward: z.number().min(0).max(10000).default(0),
    // Optional per-step overrides: stepRewards[i-1] = reward for step i
    stepRewards: z.array(z.number().min(0).max(10000)).optional().nullable(),
    // Up to 10 steps. No lower bound: an incomplete quest is saveable as a draft,
    // and upsertQuestImpl forces is_active = false until it has enough links, so a
    // half-built quest can never be shown to users.
    shortlinkSteps: z.array(shortlinkStepSchema).max(SHORTLINK_MAX_STEPS).optional(),
    minSecondsPerStep: z.number().int().min(1).max(600).default(15),
    // Up to 3 ordered lockers, completed sequentially. Same draft rule as above.
    lockerUrls: z.array(z.string().trim().url().max(2000)).max(LOCKER_MAX_URLS).optional(),
    // Check-in quest fields
    totalDays: z.number().int().min(1).max(365).default(3),
    requiredActiveSeconds: z.number().int().min(0).max(86400).default(300),
    streakMode: z.enum(["consecutive", "total"]).default("consecutive"),
    graceDays: z.number().int().min(0).max(30).default(0),
    day1AutoComplete: z.boolean().default(true),
    repeatable: z.boolean().default(false),
    defaultTimezone: z.string().trim().min(1).max(100).default("Asia/Kolkata"),
    // Network quest fields
    networkProviderIds: z.array(z.string().uuid()).max(10).default([]),
    requiredCount: z.number().int().min(1).max(10).default(3),
    minQualifyingUsd: z.number().min(0).max(100).default(0.01),
    tokenTtlHours: z.number().int().min(1).max(720).default(24),
    rewardHoldHours: z.number().int().min(0).max(720).default(0),
    // Survey quest fields
    requiredSurveys: z.number().int().min(1).max(10).default(5),
    allowedNetworks: z
      .array(z.enum(["cpxresearch", "theoremreach", "timewall"]))
      .min(1)
      .default(["cpxresearch", "theoremreach", "timewall"]),
    minPayoutUsd: z.number().min(0).max(100).default(0.5),
    maxLoi: z.number().int().min(1).max(120).nullable().optional(),
    // Feed quest fields (Top PTC, Top Shortlinks, Top Articles)
    feedKind: z.enum(["ptc", "shortlink", "article"]).nullable().optional(),
    stepsCount: z.number().int().min(1).max(20).default(10),
    backupCount: z.number().int().min(0).max(10).default(4),
    feedProviderIds: z.array(z.string().uuid()).max(10).default([]),
    minRewardUsd: z.number().min(0).max(100).default(0.1),
    minCompletionRate: z.number().int().min(0).max(100).default(50),
    maxPerNetwork: z.number().int().min(1).max(20).nullable().optional(),
    blockedDomains: z.array(z.string().trim().max(200)).max(100).default([]),
    // Timed PTC quest fields
    timedSteps: z
      .array(
        z.object({
          ad_network: z.string().trim().min(1).max(60),
          push_network: z.string().trim().min(1).max(60),
        }),
      )
      .max(10)
      .optional(),
    timedStepSeconds: z.number().int().min(10).max(600).default(60),
    timedCheckpointSeconds: z.number().int().min(5).max(120).default(10),
    timedMaxFailedTaps: z.number().int().min(1).max(5).default(2),
    // Active Time quest fields
    targetMinutes: z.number().int().min(1).max(600).default(30),
    dailyCapMinutes: z.number().int().min(1).max(600).default(120),
    graceMinutes: z.number().int().min(1).max(60).default(10),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(9999).default(0),
    // 'first_withdrawal' needs no extra field — it reads profiles.lifetime_withdrawn.
    lockType: z.enum(["none", "time", "earning", "first_withdrawal"]).default("none"),
    unlockAt: z.string().datetime({ offset: true }).nullable().optional(),
    requiredLifetimeEarned: z.number().min(0).max(100_000).nullable().optional(),
    appOnly: z.boolean().default(false),
  })
  .refine(
    (data) => {
      // Network quest: required_count must be <= pool size
      if (data.questType === "network") {
        return data.requiredCount <= data.networkProviderIds.length;
      }
      // Survey quest: must have at least one allowed network
      if (data.questType === "survey") {
        return data.allowedNetworks && data.allowedNetworks.length > 0;
      }
      return true;
    },
    {
      message:
        "Network quest: required count must be <= pool size. Survey quest: at least one network must be selected.",
      path: ["requiredCount", "allowedNetworks"],
    },
  )
  .refine(
    // Network quest: max completions per provider (NULL = 1) must be 1..required_count
    (data) =>
      data.questType !== "network" ||
      data.maxPerNetwork == null ||
      data.maxPerNetwork <= data.requiredCount,
    {
      message: "Max completions per provider must be between 1 and the required count.",
      path: ["maxPerNetwork"],
    },
  );

/** Public (authenticated): active quests for the starter row + featured page.
 *  Passes the requesting userId so lock state is computed per-user server-side.
 *  isNative flag filters app-only quests on web (can be spoofed — best effort).
 */
export const listActiveQuests = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ isNative: z.boolean().optional().default(false) }).parse(input),
  )
  .handler(withServerTiming("listActiveQuests", async ({ data, context }) => {
    const { listActiveQuestsImpl } = await import("./quests.server");
    return listActiveQuestsImpl(context.userId, data.isNative);
  }));

/** Admin: full list including inactive quests. */
export const listAdminQuests = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listAdminQuests", async ({ context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { listAdminQuestsImpl } = await import("./quests.server");
    return listAdminQuestsImpl();
  }));

/** Admin: load video quest secret codes (service role only). */
export const loadVideoSecrets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ questKey: z.string() }).parse(input))
  .handler(withServerTiming("loadVideoSecrets", async ({ data, context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { loadVideoSecretsImpl } = await import("./quests.server");
    return loadVideoSecretsImpl(data.questKey);
  }));

/** Admin: create or update a quest definition. */
export const saveQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => questFormSchema.parse(input))
  .handler(withServerTiming("saveQuest", async ({ data, context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { upsertQuestImpl } = await import("./quests.server");
    return upsertQuestImpl(data);
  }));

/** Admin: delete a quest definition (deactivates if it already has sessions). */
export const deleteQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(withServerTiming("deleteQuest", async ({ data, context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { deleteQuestImpl } = await import("./quests.server");
    return deleteQuestImpl(data.id);
  }));

/** User: begin a shortlink step — sets current_step + step_issued_at on the active session. */
export const startShortlinkStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(SHORTLINK_MAX_STEPS),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("startShortlinkStep", async ({ data, context }) => {
    const { startShortlinkStepImpl } = await import("./quests.server");
    return startShortlinkStepImpl(context.userId, data.questKey, data.step, data.isNative);
  }));

/** User: called by the /go/$key/$step return page. Validates time-check + advances / credits. */
export const completeShortlinkStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(SHORTLINK_MAX_STEPS),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("completeShortlinkStep", async ({ data, context }) => {
    const { completeShortlinkStepImpl } = await import("./quests.server");
    return completeShortlinkStepImpl(context.userId, data.questKey, data.step, data.isNative);
  }));

/** User: begin a timed PTC step — sets issued_step + step_issued_at on the active session. */
export const startTimedPtcStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(10),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("startTimedPtcStep", async ({ data, context }) => {
    const { startTimedPtcStepImpl } = await import("./quests/timed-ptc.server");
    return startTimedPtcStepImpl(context.userId, data.questKey, data.step, data.isNative);
  }));

/** User: complete a timed PTC step. Validates elapsed time, checkpoints, advances / credits. */
export const completeTimedPtcStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(10),
        checkpointsDone: z.number().int().min(0).max(100),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("completeTimedPtcStep", async ({ data, context }) => {
    const { completeTimedPtcStepImpl } = await import("./quests/timed-ptc.server");
    return completeTimedPtcStepImpl(
      context.userId,
      data.questKey,
      data.step,
      data.checkpointsDone,
      data.isNative,
    );
  }));

/** User: start a locker quest — creates a session and returns the locker URL to open. */
export const startLockerQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("startLockerQuest", async ({ data, context }) => {
    const { startLockerQuestImpl } = await import("./quests.server");
    return startLockerQuestImpl(context.userId, data.questKey, data.isNative);
  }));

/**
 * User: called by /go/locker/return after AdBlueMedia redirects back.
 * Credits the most recent 'started' locker session for the given questKey.
 */
export const completeLockerQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        isNative: z.boolean().optional().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("completeLockerQuest", async ({ data, context }) => {
    const { completeLockerQuestImpl } = await import("./quests.server");
    return completeLockerQuestImpl(context.userId, data.questKey, data.isNative);
  }));

/**
 * User: ensure check-in session exists and is valid.
 * Idempotent - client should call after loading quests.
 * Handles session creation, Day 1 auto-complete, and streak evaluation.
 */
export const ensureCheckinSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("ensureCheckinSession", async ({ data, context }) => {
    const { ensureCheckinSessionImpl } = await import("./quests.server");
    return ensureCheckinSessionImpl(context.userId, data.questKey);
  }));

/**
 * User: ping active time for check-in quest.
 * Called by client every 30s while document is visible and focused.
 * Server tracks active seconds and completes day when threshold reached.
 */
export const pingActiveTime = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("pingActiveTime", async ({ data, context }) => {
    const { pingActiveTimeImpl } = await import("./quests.server");
    return pingActiveTimeImpl(context.userId, data.questKey);
  }));

/**
 * User: check in today (tap-only mode).
 * Completes today's day immediately if required_active_seconds = 0.
 */
export const checkInToday = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("checkInToday", async ({ data, context }) => {
    const { checkInTodayImpl } = await import("./quests.server");
    return checkInTodayImpl(context.userId, data.questKey);
  }));

/**
 * User: update user's timezone (client-detected via Intl API).
 * Validates timezone server-side and enforces 7-day change limit.
 * Uses service role to write profiles.timezone (not client-writable).
 */
export const updateUserTimezone = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        timezone: z.string().trim().min(1).max(100),
      })
      .parse(input),
  )
  .handler(withServerTiming("updateUserTimezone", async ({ data, context }) => {
    const { updateUserTimezoneImpl } = await import("./quests.server");
    return updateUserTimezoneImpl(context.userId, data.timezone);
  }));

/**
 * User: open a network quest provider.
 * Generates a quest token and returns the offerwall URL.
 * Rate-limited per user.
 */
export const openQuestNetwork = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        providerId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(withServerTiming("openQuestNetwork", async ({ data, context }) => {
    const { openQuestNetworkImpl } = await import("./quests.server");
    return openQuestNetworkImpl(context.userId, data.questKey, data.providerId);
  }));

/**
 * User: get network quest progress.
 * Returns provider pool with completion status.
 */
export const getNetworkQuestProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("getNetworkQuestProgress", async ({ data, context }) => {
    const { getNetworkQuestProgressImpl } = await import("./quests.server");
    return getNetworkQuestProgressImpl(context.userId, data.questKey);
  }));

/**
 * Start a feed quest: fetch and snapshot campaigns.
 */
export const startFeedQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ questKey: z.string() }).parse(input))
  .handler(withServerTiming("startFeedQuest", async ({ context, data: { questKey } }) => {
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const { getActiveQuestByKey, startFeedQuestImpl } = await import("./quests.server");
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const db = supabaseAdmin as never;

      const quest = await getActiveQuestByKey(context.userId, questKey);
      if (!quest) {
        throw new Error("Quest not found or not unlocked");
      }

      if (!quest.feed_kind) {
        throw new Error("Not a feed quest");
      }

      const request = getRequest();
      const result = await startFeedQuestImpl(db, context.userId, questKey, quest, request);

      if (!result.success) {
        throw new Error(
          result.reason === "unavailable"
            ? "Not enough campaigns available"
            : "Failed to start quest",
        );
      }

      return { sessionId: result.sessionId };
    } catch (e) {
      console.error("[feed-quest] startFeedQuest FAILED:", e instanceof Error ? e.stack : e);
      throw e;
    }
  }));

/**
 * Open a specific feed quest step.
 */
export const openFeedQuestStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ questKey: z.string(), step: z.number().int().min(1) }).parse(input),
  )
  .handler(withServerTiming("openFeedQuestStep", async ({ context, data: { questKey, step } }) => {
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const { getActiveQuestByKey, openFeedQuestStepImpl } = await import("./quests.server");
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const db = supabaseAdmin as never;

      const quest = await getActiveQuestByKey(context.userId, questKey);
      if (!quest) {
        throw new Error("Quest not found or not unlocked");
      }

      if (!quest.feed_kind) {
        throw new Error("Not a feed quest");
      }

      const result = await openFeedQuestStepImpl(
        db,
        context.userId,
        questKey,
        step,
        quest,
        getRequest(),
      );

      if (result.error) {
        throw new Error(result.error);
      }

      return { url: result.url };
    } catch (e) {
      console.error("[feed-quest] openFeedQuestStep FAILED:", e instanceof Error ? e.stack : e);
      throw e;
    }
  }));

/**
 * Get feed quest progress (completed steps).
 */
export const getFeedQuestProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ questKey: z.string() }).parse(input))
  .handler(withServerTiming("getFeedQuestProgress", async ({ context, data: { questKey } }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as never;

    // Get active session
    const { data: session } = await db
      .from("quest_sessions")
      .select("id, feed_snapshot, status")
      .eq("user_id", context.userId)
      .eq("quest_key", questKey)
      .eq("status", "started")
      .order("started_at", { ascending: false })
      .maybeSingle();

    if (!session) {
      return { steps: [], completed: [] };
    }

    const snapshot = session.feed_snapshot as {
      source: string;
      title: string;
      rewardUsd: number;
      backup: boolean;
    }[];
    const mainSteps = (snapshot || []).filter((s) => !s.backup);

    // Get completions
    const { data: completions } = await db
      .from("quest_network_completions")
      .select("step_index")
      .eq("session_id", session.id)
      .eq("kind", "feed");

    const completedStepIndexes = new Set((completions || []).map((c: never) => c.step_index));

    return {
      steps: mainSteps.map((s, idx) => ({
        step: idx + 1,
        source: s.source,
        title: s.title,
        rewardUsd: s.rewardUsd,
        completed: completedStepIndexes.has(idx + 1),
      })),
      completed: Array.from(completedStepIndexes),
    };
  }));

/**
 * User: fetch survey feed for a survey quest.
 * Returns mixed list of surveys from allowed networks (CPX, TheoremReach, Timewall).
 * Requires Request context for IP and User-Agent headers.
 */
export const fetchSurveyFeed = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        sessionId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(withServerTiming("fetchSurveyFeed", async ({ data, context }) => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { detectIpFromRequest, detectCountryFromRequest } = await import("./offers/geo.server");
    const { getActiveQuestByKey } = await import("./quests.server");
    const { fetchSurveyFeed: fetchSurveyFeedImpl } = await import("./surveys/survey-feed.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Get quest configuration
    const quest = await getActiveQuestByKey(context.userId, data.questKey);
    if (!quest) {
      throw new Error("Quest not found or not unlocked");
    }

    if (quest.quest_type !== "survey") {
      throw new Error("Not a survey quest");
    }

    // Extract IP and User-Agent from request using proper getRequest()
    const request = getRequest();
    const ip = detectIpFromRequest();
    const countryCode = detectCountryFromRequest();
    const userAgent = request?.headers?.get("user-agent") || "Mozilla/5.0";

    // Require valid IP and country
    if (!ip || !countryCode) {
      return {
        surveys: [],
        networks: [
          {
            network: "system" as const,
            ok: false,
            count: 0,
            reason: `Unable to determine ${!ip ? "IP address" : "country"}. Network targeting requires valid geo data.`,
          },
        ],
      };
    }

    // Fetch user survey profile if it exists
    const { data: profileData } = await supabaseAdmin
      .from("user_survey_profiles")
      .select("birth_date, gender, postal_code, country_code, updated_at")
      .eq("user_id", context.userId)
      .maybeSingle();

    const profile = profileData
      ? {
          birthDate: profileData.birth_date,
          age: profileData.birth_date
            ? (() => {
                const birth = new Date(profileData.birth_date);
                const today = new Date();
                let age = today.getFullYear() - birth.getFullYear();
                const monthDiff = today.getMonth() - birth.getMonth();
                if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
                  age--;
                }
                return age;
              })()
            : 0,
          gender: profileData.gender as "male" | "female",
          postalCode: profileData.postal_code || undefined,
          countryCode: profileData.country_code,
          updatedAt: profileData.updated_at,
        }
      : null;

    // Fetch surveys from allowed networks
    const result = await fetchSurveyFeedImpl({
      userId: context.userId,
      sessionId: data.sessionId,
      ip,
      countryCode,
      userAgent,
      allowedNetworks: quest.allowed_networks as ("cpxresearch" | "theoremreach" | "timewall")[],
      minPayoutUsd: quest.min_payout_usd ?? undefined,
      maxLoi: quest.max_loi ?? undefined,
      profile,
    });

    console.log(`[quest-survey-feed] Quest ${data.questKey} for user ${context.userId.substring(0, 8)}`);
    console.log(`[quest-survey-feed] IP: ${ip}, Country: ${countryCode}, Has Profile: ${profile !== null}`);
    console.log(`[quest-survey-feed] Allowed networks: ${quest.allowed_networks?.join(", ")}`);
    console.log(`[quest-survey-feed] Filters: minPayout=$${quest.min_payout_usd ?? "none"}, maxLoi=${quest.max_loi ?? "none"}min`);
    console.log(`[quest-survey-feed] Raw surveys count: ${result.surveys.length}`);
    console.log(`[quest-survey-feed] Networks status:`, result.networks.map(n => `${n.network}(${n.ok ? n.count : "FAIL:" + n.reason})`).join(", "));

    // Separate surveys per network
    const cpxSurveys = result.surveys.filter((s) => s.network === "cpxresearch");
    const theoremreachSurveys = result.surveys.filter((s) => s.network === "theoremreach");

    console.log(`[quest-survey-feed] Before sort: CPX=${cpxSurveys.length}, TheoremReach=${theoremreachSurveys.length}`);

    // Mix surveys based on performance score
    // Score = (conversion × 0.6) + (rating × 20 × 0.3) + (payout × 10 × 0.1)
    const timewallSurveys = result.surveys.filter((s) => s.network === "timewall");
    const allSurveys = [...cpxSurveys, ...theoremreachSurveys, ...timewallSurveys];
    
    allSurveys.sort((a, b) => {
      const scoreA = 
        (a.conversionRate || 0) * 0.6 + 
        (a.rating || 0) * 20 * 0.3 + 
        (a.payoutUsd || 0) * 10 * 0.1;
      
      const scoreB = 
        (b.conversionRate || 0) * 0.6 + 
        (b.rating || 0) * 20 * 0.3 + 
        (b.payoutUsd || 0) * 10 * 0.1;
      
      return scoreB - scoreA; // Highest score first
    });

    console.log(`[quest-survey-feed] After performance sort: ${allSurveys.length} surveys`);

    // The "complete your profile" entry goes first (payout 0 would sort it last).
    allSurveys.sort((a, b) => Number(Boolean(b.isProfile)) - Number(Boolean(a.isProfile)));

    // Coins the user gets for each survey (1000 coins = $1), for the cards. CPX reports the publisher
    // amount, so its multiplier is applied here; the other networks' payoutUsd already includes it.
    const [{ data: rateRow }, { data: cpxRow }] = await Promise.all([
      supabaseAdmin.from("app_settings").select("value").eq("key", "exchange_rate").maybeSingle(),
      supabaseAdmin.from("sdk_offerwall_providers").select("reward_multiplier").eq("slug", "cpxresearch").maybeSingle(),
    ]);
    const coinRate = Number(rateRow?.value ?? 1000);
    const cpxMultiplier = Number(cpxRow?.reward_multiplier ?? 0.8);

    // Combine: sorted by performance
    const sortedSurveys = allSurveys.map((survey) => ({
      ...survey,
      payoutCoins: Math.round(survey.payoutUsd * coinRate * (survey.network === "cpxresearch" ? cpxMultiplier : 1)),
    }));

    console.log(`[quest-survey-feed] Final survey count: ${sortedSurveys.length}`);

    return {
      surveys: sortedSurveys,
      networks: result.networks,
    };
  }));

/**
 * User: start a survey quest session.
 * Creates a new session and returns the session ID.
 */
export const startSurveyQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("startSurveyQuest", async ({ data, context }) => {
    const { getActiveQuestByKey } = await import("./quests.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const quest = await getActiveQuestByKey(context.userId, data.questKey);
    if (!quest) {
      throw new Error("Quest not found or not unlocked");
    }

    if (quest.quest_type !== "survey") {
      throw new Error("Not a survey quest");
    }

    // Check if there's already an active session
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabaseAdmin as unknown as { from: (t: string) => any };
    const { data: existingSession } = await db
      .from("quest_sessions")
      .select("id")
      .eq("user_id", context.userId)
      .eq("quest_key", data.questKey)
      .eq("status", "started")
      .maybeSingle();

    if (existingSession) {
      return { sessionId: existingSession.id };
    }

    // Create new session
    const { data: newSession, error } = await db
      .from("quest_sessions")
      .insert({
        user_id: context.userId,
        quest_key: data.questKey,
        quest_type: "survey",
        status: "started",
      })
      .select("id")
      .single();

    if (error) {
      throw new Error(`Failed to create survey quest session: ${error.message}`);
    }

    return { sessionId: newSession.id };
  }));

/**
 * User: get survey quest progress.
 * Returns completed survey count and required count.
 */
export const getSurveyQuestProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("getSurveyQuestProgress", async ({ data, context }) => {
    const { getActiveQuestByKey } = await import("./quests.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const quest = await getActiveQuestByKey(context.userId, data.questKey);
    if (!quest) {
      throw new Error("Quest not found or not unlocked");
    }

    if (quest.quest_type !== "survey") {
      throw new Error("Not a survey quest");
    }

    // Get active session
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabaseAdmin as unknown as { from: (t: string) => any };
    const { data: session } = await db
      .from("quest_sessions")
      .select("id, status")
      .eq("user_id", context.userId)
      .eq("quest_key", data.questKey)
      .in("status", ["started", "verified"])
      .order("started_at", { ascending: false })
      .maybeSingle();

    if (!session) {
      return {
        completed: 0,
        required: quest.required_surveys,
        isComplete: false,
      };
    }

    // Count completed surveys from quest_step_credits
    const { data: credits } = await db
      .from("quest_step_credits")
      .select("step_index")
      .eq("session_id", session.id);

    const completedCount = (credits || []).length;

    return {
      completed: completedCount,
      required: quest.required_surveys,
      isComplete: session.status === "verified",
    };
  }));

/** Admin: list enabled SDK offerwall providers for quest configuration. */
export const listSdkProvidersForQuests = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listSdkProvidersForQuests", async ({ context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("sdk_offerwall_providers")
      .select("id, name, slug, enabled, status")
      .eq("enabled", true)
      .order("name", { ascending: true });

    if (error) throw error;
    return data || [];
  }));

// ========== Active Time Quest Functions ==========

/**
 * Get active time quest key if user has one active and started.
 */
export const getActiveTimeQuestKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getActiveTimeQuestKey", async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    
    // Get active time quest that is active and not locked
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabaseAdmin as unknown as { from: (t: string) => any };
    
    const { data: quest } = await db
      .from("quests")
      .select("key, target_minutes")
      .eq("quest_type", "active_time")
      .eq("is_active", true)
      .order("created_at", { ascending: true }) // Pick oldest first if multiple exist
      .limit(1)
      .maybeSingle();
    
    if (!quest) {
      return { questKey: null };
    }
    
    // Check if user has completed this quest
    const { data: progress } = await db
      .from("quest_active_time_progress")
      .select("total_seconds, credited_at")
      .eq("user_id", context.userId)
      .eq("quest_key", quest.key)
      .maybeSingle();
    
    // Return quest key if:
    // 1. User has no progress yet (new user, quest available)
    // 2. User has progress but hasn't completed or claimed it yet
    if (!progress) {
      // New user - quest is available
      return { questKey: quest.key };
    }
    
    // User has progress - check if incomplete
    if (!progress.credited_at && progress.total_seconds < quest.target_minutes * 60) {
      return { questKey: quest.key };
    }
    
    // Already completed/claimed
    return { questKey: null };
  }));

/**
 * Process active time ping - server authoritative time tracking.
 * Client sends ping every 30s, server credits min(gap, 35s) with <20s filter.
 * Auto-claims reward when target is reached.
 */
export const processActiveTimePing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        pingToken: z.string().nullable(),
        isActive: z.boolean().default(true),
      })
      .parse(input),
  )
  .handler(withServerTiming("processActiveTimePing", async ({ data, context }) => {
    const { processActiveTimePingImpl, claimActiveTimeRewardImpl } = await import("./quests.server");
    const result = await processActiveTimePingImpl(context.userId, data.questKey, data.pingToken, data.isActive);
    
    // Auto-claim if target reached
    if (result.success && result.canClaim) {
      try {
        const claimResult = await claimActiveTimeRewardImpl(context.userId, data.questKey);
        if (claimResult.success) {
          return { ...result, autoClaimed: true };
        }
      } catch (err) {
        console.error("[active-time] Auto-claim failed:", err);
      }
    }
    
    return result;
  }));

/**
 * Get quest active time progress - read initial state from DB
 */
export const getQuestActiveTimeProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("getQuestActiveTimeProgress", async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // 1. Read progress from quest_active_time_progress (no FK to quests)
    const { data: progress, error: progressError } = await supabaseAdmin
      .from("quest_active_time_progress")
      .select("total_seconds, today_seconds, today_date")
      .eq("user_id", context.userId)
      .eq("quest_key", data.questKey)
      .maybeSingle();
    
    if (progressError) {
      console.error("[getQuestActiveTimeProgress] DB error:", progressError);
      throw new Error(`Failed to load progress: ${progressError.message}`);
    }
    
    if (!progress) {
      // No progress row yet - user hasn't started quest
      return null;
    }
    
    // 2. Read target_minutes from quests table separately
    const { data: quest, error: questError } = await supabaseAdmin
      .from("quests")
      .select("target_minutes")
      .eq("key", data.questKey)
      .maybeSingle();
    
    if (questError) {
      console.error("[getQuestActiveTimeProgress] Quest lookup error:", questError);
      throw new Error(`Failed to load quest config: ${questError.message}`);
    }
    
    const targetMinutes = quest?.target_minutes ?? 120; // Default 2 hours
    
    return {
      totalSeconds: progress.total_seconds,
      todaySeconds: progress.today_seconds,
      todayDate: progress.today_date,
      targetSeconds: targetMinutes * 60,
    };
  }));

/**
 * Start active time grace period - called when user clicks an offer.
 * Grace period allows 10min after offer click, max 3/hour, 24h cooldown per offer.
 */
export const startActiveTimeGrace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        offerId: z.string().min(1).max(200),
      })
      .parse(input),
  )
  .handler(withServerTiming("startActiveTimeGrace", async ({ data, context }) => {
    const { startActiveTimeGraceImpl } = await import("./quests.server");
    return await startActiveTimeGraceImpl(context.userId, data.questKey, data.offerId);
  }));

/**
 * End active time grace period - called when user closes offer or grace expires.
 */
export const endActiveTimeGrace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("endActiveTimeGrace", async ({ data, context }) => {
    const { endActiveTimeGraceImpl } = await import("./quests.server");
    return await endActiveTimeGraceImpl(context.userId, data.questKey);
  }));

/**
 * Claim active time quest reward - atomic Postgres function.
 */
export const claimActiveTimeReward = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
      })
      .parse(input),
  )
  .handler(withServerTiming("claimActiveTimeReward", async ({ data, context }) => {
    const { claimActiveTimeRewardImpl } = await import("./quests.server");
    return await claimActiveTimeRewardImpl(context.userId, data.questKey);
  }));

// ========== Sponsor PTC Quest Functions ==========

/**
 * Issue a handoff URL for a sponsor PTC step.
 * Web only (rejects native). Returns URL: https://{step.host}/ptc?t={token}
 */
export const issueSponsorHandoff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        stepIndex: z.number().int().min(1).max(5),
        isNative: z.boolean().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("issueSponsorHandoff", async ({ data, context }) => {
    const { issueSponsorHandoffImpl } = await import("./quests/sponsor-ptc.server");
    return await issueSponsorHandoffImpl(
      context.userId,
      data.questKey,
      data.stepIndex,
      data.isNative,
    );
  }));

/**
 * Redeem a handoff token and create a session token.
 * Public, no auth required.
 */
export const redeemSponsorHandoff = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        token: z.string().min(1),
        requestHost: z.string().min(1),
      })
      .parse(input),
  )
  .handler(withServerTiming("redeemSponsorHandoff", async ({ data }) => {
    const { redeemSponsorHandoffImpl } = await import("./quests/sponsor-ptc.server");
    return await redeemSponsorHandoffImpl(data.token, data.requestHost);
  }));

/**
 * Get current state for a sponsor PTC session.
 * Public, requires valid session token.
 */
export const getSponsorState = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        sessionToken: z.string().min(1),
      })
      .parse(input),
  )
  .handler(withServerTiming("getSponsorState", async ({ data }) => {
    const { getSponsorStateImpl } = await import("./quests/sponsor-ptc.server");
    return await getSponsorStateImpl(data.sessionToken);
  }));

/**
 * Start a sponsor PTC visit.
 * Public, requires valid session token.
 */
export const startSponsorVisit = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        sessionToken: z.string().min(1),
      })
      .parse(input),
  )
  .handler(withServerTiming("startSponsorVisit", async ({ data }) => {
    const { startSponsorVisitImpl } = await import("./quests/sponsor-ptc.server");
    return await startSponsorVisitImpl(data.sessionToken);
  }));

/**
 * Return from a sponsor PTC visit.
 * Public, requires valid session token.
 */
export const returnSponsorVisit = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        sessionToken: z.string().min(1),
        wasHidden: z.boolean(),
      })
      .parse(input),
  )
  .handler(withServerTiming("returnSponsorVisit", async ({ data }) => {
    const { returnSponsorVisitImpl } = await import("./quests/sponsor-ptc.server");
    return await returnSponsorVisitImpl(data.sessionToken, data.wasHidden);
  }));

/**
 * Complete a sponsor PTC step.
 * Derives userId and questKey from session token.
 * Requires authentication.
 */
export const completeSponsorStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        sessionToken: z.string().min(1),
      })
      .parse(input),
  )
  .handler(withServerTiming("completeSponsorStep", async ({ data }) => {
    const { completeSponsorStepImpl } = await import("./quests/sponsor-ptc.server");
    return await completeSponsorStepImpl(data.sessionToken);
  }));


/**
 * Start a video quest step.
 * Returns Terabox URL only - never exposes secret code.
 * Records opened_at server timestamp for min_seconds validation.
 */
export const startVideoStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(10),
        isNative: z.boolean().default(false),
      })
      .parse(input),
  )
  .handler(withServerTiming("startVideoStep", async ({ data, context }) => {
    const { startVideoStepImpl } = await import("./quests.server");
    return startVideoStepImpl(context.userId, data.questKey, data.step, data.isNative);
  }));

/**
 * Submit video code for verification.
 * Verifies code, credits reward, tracks failures with 5-minute lockout after 5 attempts.
 */
export const submitVideoCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        questKey: z.string().min(1).max(40),
        step: z.number().int().min(1).max(10),
        code: z.string().min(1).max(100),
      })
      .parse(input),
  )
  .handler(withServerTiming("submitVideoCode", async ({ data, context }) => {
    const { submitVideoCodeImpl } = await import("./quests.server");
    return submitVideoCodeImpl(context.userId, data.questKey, data.step, data.code);
  }));
