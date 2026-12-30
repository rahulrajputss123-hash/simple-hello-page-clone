/**
 * Network Offer Tasks - Admin CRUD and User Functions
 * 
 * Functions callable from routes for admin management and user access.
 * Server-only postback processing is in offer-tasks.server.ts.
 */

import { createServerFn } from "@tanstack/react-start";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (t: string) => any };

/**
 * List all offer tasks (admin only)
 * Returns tasks with offer details and completion counts
 */
export const listOfferTasks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => data as {})
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { data, error } = await db
      .from("offer_tasks")
      .select(`
        *,
        offers (
          id,
          title,
          description,
          requirements,
          external_offer_id,
          network_payout,
          reward_amount,
          countries,
          devices,
          expires_at,
          is_active,
          source,
          provider_id,
          last_seen_at,
          offer_providers (slug, name)
        )
      `)
      .order("created_at", { ascending: false });

    if (error) throw new Error(error.message);

    const { offerNetworkState } = await import("./offers/gone-offers");
    const { providerLatestSeen } = await import("./offers/gone-offers.server");
    const latestSeen = await providerLatestSeen((data || []).map((t: any) => t.offers?.provider_id));

    // Get detailed stats for each task
    const tasksWithStats = await Promise.all(
      (data || []).map(async (task: any) => {
        // Total completions (non-reversed)
        const { count: totalCompletions } = await db
          .from("offer_task_completions")
          .select("*", { count: "exact", head: true })
          .eq("offer_task_id", task.id)
          .eq("status", "completed");

        // Count start attempts from automation_logs
        const { count: startAttempts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "offer_task_start");

        // Calculate slots used vs max
        const slotsUsed = totalCompletions || 0;
        const slotsMax = task.max_slots;
        const slotsLeft = slotsMax ? Math.max(0, slotsMax - slotsUsed) : null;

        // Calculate completion rate
        const starts = startAttempts || 0;
        const completions = totalCompletions || 0;
        const completionRate = starts > 0 ? (completions / starts) * 100 : 0;

        // Get display mode breakdown
        const { data: classicStats } = await db
          .from("offer_task_completions")
          .select("id", { count: "exact", head: true })
          .eq("offer_task_id", task.id)
          .eq("display_mode", "classic")
          .eq("status", "completed");

        const { data: microtaskStats } = await db
          .from("offer_task_completions")
          .select("id", { count: "exact", head: true })
          .eq("offer_task_id", task.id)
          .eq("display_mode", "microtask")
          .eq("status", "completed");

        const { count: classicStarts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "offer_task_start")
          .eq("status", "success")
          .contains("context", { display_mode: "classic" });

        const { count: microtaskStarts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "offer_task_start")
          .eq("status", "success")
          .contains("context", { display_mode: "microtask" });

        return {
          ...task,
          // Shown in the admin list: users no longer see this task.
          network_state: task.offers ? offerNetworkState(task.offers, latestSeen) : ("ok" as const),
          stats: {
            total_starts: starts,
            total_completions: completions,
            completion_rate: completionRate,
            slots_used: slotsUsed,
            slots_max: slotsMax,
            slots_left: slotsLeft,
            by_display_mode: {
              classic: {
                starts: classicStarts || 0,
                completions: (classicStats as any)?.count || 0,
                rate: (classicStarts || 0) > 0 
                  ? (((classicStats as any)?.count || 0) / (classicStarts || 0)) * 100 
                  : 0,
              },
              microtask: {
                starts: microtaskStarts || 0,
                completions: (microtaskStats as any)?.count || 0,
                rate: (microtaskStarts || 0) > 0 
                  ? (((microtaskStats as any)?.count || 0) / (microtaskStarts || 0)) * 100 
                  : 0,
              },
            },
          },
        };
      })
    );

    return tasksWithStats;
  });

/**
 * Create or update offer task (admin only)
 */
const saveOfferTaskSchema = z.object({
  id: z.string().optional(),
  offerId: z.string(),
  titleOverride: z.string().optional(),
  description: z.string().optional(),
  rewardAmount: z.number().min(0.01),
  isActive: z.boolean(),
  estimatedMinutes: z.number().int().min(1).optional().nullable(),
  maxSlots: z.number().int().min(1).optional().nullable(),
  countries: z.array(z.string()).optional(),
  devices: z.array(z.enum(["android", "ios", "web"])).optional(),
  displayMode: z.enum(["classic", "microtask"]),
  steps: z.array(z.string()).optional(),
});

export const saveOfferTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => saveOfferTaskSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    // Get offer details to validate countries/devices
    const { data: offer, error: offerError } = await db
      .from("offers")
      .select("countries, devices")
      .eq("id", data.offerId)
      .maybeSingle();

    if (offerError || !offer) {
      throw new Error("Offer not found");
    }

    // Validate that task countries are a subset of offer countries (if offer has restrictions)
    if (data.countries && data.countries.length > 0) {
      const offerCountries = offer.countries || [];
      if (offerCountries.length > 0) {
        const invalidCountries = data.countries.filter(
          (c) => !offerCountries.includes(c.toUpperCase())
        );
        if (invalidCountries.length > 0) {
          throw new Error(
            `Task countries must be a subset of offer countries. Invalid: ${invalidCountries.join(", ")}`
          );
        }
      }
    }

    // Validate that task devices are a subset of offer devices (if offer has restrictions)
    if (data.devices && data.devices.length > 0) {
      const offerDevices = (offer.devices || []).map((d: string) => d.toLowerCase());
      if (offerDevices.length > 0) {
        const invalidDevices = data.devices.filter(
          (d) => !offerDevices.includes(d.toLowerCase())
        );
        if (invalidDevices.length > 0) {
          throw new Error(
            `Task devices must be a subset of offer devices. Invalid: ${invalidDevices.join(", ")}`
          );
        }
      }
    }

    const payload = {
      offer_id: data.offerId,
      title_override: data.titleOverride || null,
      description: data.description || null,
      reward_amount: data.rewardAmount,
      is_active: data.isActive,
      estimated_minutes: data.estimatedMinutes || null,
      max_slots: data.maxSlots || null,
      countries: data.countries || [],
      devices: data.devices || [],
      display_mode: data.displayMode,
      steps: data.steps || [],
    };

    if (data.id) {
      // Update existing task
      const { error } = await db
        .from("offer_tasks")
        .update(payload)
        .eq("id", data.id);

      if (error) throw new Error(error.message);
    } else {
      // Create new task (unique constraint on offer_id prevents duplicates)
      const { error } = await db
        .from("offer_tasks")
        .insert(payload);

      if (error) {
        if (error.code === "23505") {
          throw new Error("An offer task already exists for this offer");
        }
        throw new Error(error.message);
      }
    }

    return { success: true };
  });

/**
 * Turn an offer task on or off (admin only). Changes only is_active: the list switch must not resend
 * (and overwrite) the task's title, description, countries, devices or steps.
 */
export const setOfferTaskActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string().min(1), isActive: z.boolean() }).parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { error } = await db.from("offer_tasks").update({ is_active: data.isActive }).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

/**
 * Delete offer task (admin only)
 * Completions are preserved via CASCADE
 */
const deleteOfferTaskSchema = z.object({
  id: z.string(),
});

export const deleteOfferTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => deleteOfferTaskSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { error } = await db
      .from("offer_tasks")
      .delete()
      .eq("id", data.id);

    if (error) throw new Error(error.message);

    return { success: true };
  });

/**
 * Get active offer tasks for user (geo/device/expiry filtered)
 * Returns tasks with eligibility info
 */
export const getActiveOfferTasks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => data as {})
  .handler(async ({ context }) => {
    // Determine user's country using same logic as existing offer code:
    // 1. Try detectCountryFromRequest() (from request headers)
    // 2. Fall back to getUserCountry(userId) (from profile)
    const { detectCountryFromRequest } = await import("./offers/geo.server");
    const { getUserCountry } = await import("./profile.server");

    let userCountry = detectCountryFromRequest();
    let countrySource: "header" | "profile" | "none" = userCountry ? "header" : "none";

    if (!userCountry) {
      userCountry = await getUserCountry(context.userId);
      countrySource = userCountry ? "profile" : "none";
    }

    // Get user's device from profile (null = unknown -> show all; errors never fail the request)
    const { getUserDeviceType } = await import("./profile.server");
    const userDevice = await getUserDeviceType(context.supabase, context.userId);

    // Fetch all active offer tasks with offer details
    const { data: tasks, error } = await db
      .from("offer_tasks")
      .select(`
        *,
        offers (
          id,
          title,
          description,
          icon,
          image_url,
          reward_amount,
          countries,
          devices,
          expires_at,
          is_active,
          source,
          provider_id,
          last_seen_at,
          click_url,
          external_offer_id,
          payout_mode,
          offer_providers (slug, name)
        )
      `)
      .eq("is_active", true);

    if (error) throw new Error(error.message);
    if (!tasks) return [];

    // Check which tasks user has already completed by looking at offer_claims
    // (users can't read offer_task_completions due to RLS)
    const { data: claims } = await context.supabase
      .from("offer_claims")
      .select("offer_id")
      .eq("user_id", context.userId)
      .eq("status", "approved");

    const completedOfferIds = new Set((claims || []).map((c: any) => c.offer_id));

    const { isOfferGone } = await import("./offers/gone-offers");
    const { providerLatestSeen } = await import("./offers/gone-offers.server");
    const latestSeen = await providerLatestSeen(tasks.map((t: any) => t.offers?.provider_id));

    // Filter and enrich tasks
    const eligibleTasks = tasks
      .filter((task: any) => {
        const offer = task.offers;
        if (!offer) return false;

        // Check if offer is active
        if (!offer.is_active) return false;
        if (isOfferGone(offer, latestSeen)) return false;

        // Check if expired
        if (offer.expires_at && new Date(offer.expires_at) < new Date()) {
          return false;
        }

        // Check if already completed
        if (completedOfferIds.has(offer.id)) return false;

        // Check geo restrictions
        // Rule: empty/null countries array = worldwide (allowed for everyone)
        //       otherwise user's country (uppercase) must be in the array
        //       if user country is unknown (null) and offer has restricted list, HIDE (fail closed)
        const offerCountries = offer.countries;
        const hasCountryRestriction = Array.isArray(offerCountries) && offerCountries.length > 0;

        if (hasCountryRestriction) {
          // Offer has country restrictions
          if (!userCountry) {
            // User country unknown + restricted offer = hide
            console.log("[offer-tasks] geo", {
              taskId: task.id,
              offerCountries,
              userCountry: null,
              source: countrySource,
              shown: false,
            });
            return false;
          }

          // Check if user's country (uppercase) is in the allowed list
          const userCountryUpper = userCountry.toUpperCase();
          const allowed = offerCountries.includes(userCountryUpper);

          console.log("[offer-tasks] geo", {
            taskId: task.id,
            offerCountries,
            userCountry: userCountryUpper,
            source: countrySource,
            shown: allowed,
          });

          if (!allowed) return false;
        } else {
          // No country restriction = worldwide
          console.log("[offer-tasks] geo", {
            taskId: task.id,
            offerCountries: offerCountries || [],
            userCountry: userCountry || null,
            source: countrySource,
            shown: true,
          });
        }

        // Check device restrictions (empty array or null = all devices)
        if (offer.devices && offer.devices.length > 0 && userDevice) {
          // Normalize device types: "mobile" matches both "Android" and "iOS"
          const normalizedDevices = offer.devices.map((d: string) => d.toLowerCase());
          const normalizedUserDevice = userDevice.toLowerCase();

          const matches =
            normalizedDevices.includes(normalizedUserDevice) ||
            (normalizedUserDevice === "android" && normalizedDevices.includes("mobile")) ||
            (normalizedUserDevice === "ios" && normalizedDevices.includes("mobile"));

          if (!matches) return false;
        }

        return true;
      })
      .map((task: any) => ({
        id: task.id,
        offer_id: task.offer_id,
        title: task.title_override || task.offers.title,
        description: task.offers.description,
        icon: task.offers.icon,
        image_url: task.offers.image_url,
        reward_amount: task.reward_amount, // Fixed task reward
        click_url: task.offers.click_url,
        external_offer_id: task.offers.external_offer_id,
        provider_slug: task.offers.offer_providers?.slug,
        provider_name: task.offers.offer_providers?.name,
        payout_mode: task.offers.payout_mode,
        expires_at: task.offers.expires_at,
      }));

    return eligibleTasks;
  });

/**
 * Validate offer task eligibility before starting
 * Returns error string if ineligible, null if eligible
 * This runs on the server when the user clicks Start to prevent hidden tasks from being started via API
 * Also logs the start attempt for analytics
 */
const validateOfferTaskEligibilitySchema = z.object({
  taskId: z.string(),
});

export const validateOfferTaskEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => validateOfferTaskEligibilitySchema.parse(data))
  .handler(async ({ context, data }) => {
    // Get task with display_mode for logging
    const { data: task } = await db
      .from("offer_tasks")
      .select("display_mode")
      .eq("id", data.taskId)
      .maybeSingle();

    // Log start attempt (before validation)
    try {
      const { logAutomation } = await import("./automation/logs.server");
      await logAutomation({
        eventType: "offer_task_start",
        status: "initiated",
        source: "offer_tasks",
        userId: context.userId,
        message: "Offer task start initiated",
        referenceId: data.taskId,
        context: {
          display_mode: task?.display_mode || "unknown",
        },
      });
    } catch (err) {
      console.error("[offer-tasks] Failed to log start initiation:", err);
    }

    // Determine user's country using same logic as getActiveOfferTasks
    const { detectCountryFromRequest } = await import("./offers/geo.server");
    const { getUserCountry } = await import("./profile.server");

    let userCountry = detectCountryFromRequest();
    let countrySource: "header" | "profile" | "none" = userCountry ? "header" : "none";

    if (!userCountry) {
      userCountry = await getUserCountry(context.userId);
      countrySource = userCountry ? "profile" : "none";
    }

    // Get user's device from profile (null = unknown -> show all; errors never fail the request)
    const { getUserDeviceType } = await import("./profile.server");
    const userDevice = await getUserDeviceType(context.supabase, context.userId);

    // Fetch task with offer details
    const { data: fullTask, error } = await db
      .from("offer_tasks")
      .select(`
        *,
        offers (
          id,
          countries,
          devices,
          expires_at,
          is_active,
          source,
          provider_id,
          last_seen_at
        )
      `)
      .eq("id", data.taskId)
      .eq("is_active", true)
      .maybeSingle();

    if (error) {
      await logStartResult(context.userId, data.taskId, false, "task_fetch_error", task?.display_mode);
      throw new Error(error.message);
    }
    if (!fullTask) {
      await logStartResult(context.userId, data.taskId, false, "task_not_found", task?.display_mode);
      return { error: "Task not found or inactive" };
    }

    const offer = fullTask.offers;
    if (!offer) {
      await logStartResult(context.userId, data.taskId, false, "offer_not_found", task?.display_mode);
      return { error: "Offer not found" };
    }

    // Check if offer is active
    if (!offer.is_active) {
      await logStartResult(context.userId, data.taskId, false, "offer_inactive", task?.display_mode);
      return { error: "Offer is no longer active" };
    }

    // The network stopped sending this offer: do not let it start.
    const { isOfferGone } = await import("./offers/gone-offers");
    const { providerLatestSeen } = await import("./offers/gone-offers.server");
    if (isOfferGone(offer, await providerLatestSeen([offer.provider_id]))) {
      await logStartResult(context.userId, data.taskId, false, "offer_gone", task?.display_mode);
      return { error: "Offer is no longer available" };
    }

    // Check if expired
    if (offer.expires_at && new Date(offer.expires_at) < new Date()) {
      await logStartResult(context.userId, data.taskId, false, "offer_expired", task?.display_mode);
      return { error: "Offer has expired" };
    }

    // Check if already completed
    const { data: existingClaim } = await context.supabase
      .from("offer_claims")
      .select("id")
      .eq("user_id", context.userId)
      .eq("offer_id", offer.id)
      .eq("status", "approved")
      .maybeSingle();

    if (existingClaim) {
      await logStartResult(context.userId, data.taskId, false, "already_completed", task?.display_mode);
      return { error: "You have already completed this offer" };
    }

    // Check geo restrictions
    const offerCountries = offer.countries;
    const hasCountryRestriction = Array.isArray(offerCountries) && offerCountries.length > 0;

    if (hasCountryRestriction) {
      if (!userCountry) {
        console.log("[offer-tasks] start validation", {
          taskId: data.taskId,
          offerCountries,
          userCountry: null,
          source: countrySource,
          allowed: false,
          reason: "unknown country with restrictions",
        });
        await logStartResult(context.userId, data.taskId, false, "country_unknown", task?.display_mode);
        return { error: "This offer is not available in your region" };
      }

      const userCountryUpper = userCountry.toUpperCase();
      const allowed = offerCountries.includes(userCountryUpper);

      console.log("[offer-tasks] start validation", {
        taskId: data.taskId,
        offerCountries,
        userCountry: userCountryUpper,
        source: countrySource,
        allowed,
      });

      if (!allowed) {
        await logStartResult(context.userId, data.taskId, false, "country_not_allowed", task?.display_mode);
        return { error: "This offer is not available in your region" };
      }
    }

    // Check device restrictions
    if (offer.devices && offer.devices.length > 0 && userDevice) {
      const normalizedDevices = offer.devices.map((d: string) => d.toLowerCase());
      const normalizedUserDevice = userDevice.toLowerCase();

      const matches =
        normalizedDevices.includes(normalizedUserDevice) ||
        (normalizedUserDevice === "android" && normalizedDevices.includes("mobile")) ||
        (normalizedUserDevice === "ios" && normalizedDevices.includes("mobile"));

      if (!matches) {
        await logStartResult(context.userId, data.taskId, false, "device_not_allowed", task?.display_mode);
        return { error: "This offer is not available on your device" };
      }
    }

    // Admin "Task preview mode": the task list shows every task to this admin, but only tasks that match
    // the admin's OWN country/device may start (effective targeting = task override, else offer).
    // Decided on the server from the admin role + the admin's stored flag; nothing from the client.
    const { isOfferTaskPreviewActive } = await import("./offer-tasks/preview.server");
    if (await isOfferTaskPreviewActive(context.supabase, context.userId)) {
      const { taskMatchesViewer } = await import("./offer-tasks/targeting");
      if (!taskMatchesViewer(fullTask, offer, { country: userCountry, device: userDevice })) {
        await logStartResult(context.userId, data.taskId, false, "preview_not_for_viewer", task?.display_mode);
        return { error: "Preview only: this task is not for your country or device" };
      }
    }

    // Log successful validation
    await logStartResult(context.userId, data.taskId, true, null, task?.display_mode);

    return { error: null };
  });

/**
 * Log offer task start result for analytics
 */
async function logStartResult(
  userId: string,
  taskId: string,
  success: boolean,
  errorReason: string | null,
  displayMode?: string,
): Promise<void> {
  try {
    const { logAutomation } = await import("./automation/logs.server");
    await logAutomation({
      eventType: "offer_task_start",
      status: success ? "success" : "error",
      source: "offer_tasks",
      userId,
      message: success
        ? "Offer task started successfully"
        : `Offer task start failed: ${errorReason}`,
      referenceId: taskId,
      context: {
        display_mode: displayMode,
        error_reason: errorReason,
      },
    });
  } catch (err) {
    console.error("[offer-tasks] Failed to log start result:", err);
  }
}

/**
 * Search offers for admin task creation
 * Returns offers from providers with offer_tasks_enabled=true in sync_config
 * 
 * To enable a provider for offer tasks, add to its sync_config:
 * { "offer_tasks_enabled": true }
 * 
 * Currently supported: torox, gemiad, adbluemedia, ogads, adswedmedia, cpalead
 */
const searchOffersForTasksSchema = z.object({
  query: z.string().optional(),
  providerSlugs: z.array(z.string()).optional(),
  limit: z.number().default(50),
});

export const searchOffersForTasks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => searchOffersForTasksSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    let providerSlugs: string[];
    
    if (data.providerSlugs) {
      // Use provided slugs if specified
      providerSlugs = data.providerSlugs;
    } else {
      // Query providers with offer_tasks_enabled=true in sync_config
      const { data: providers, error: providerError } = await db
        .from("offer_providers")
        .select("slug, sync_config")
        .eq("enabled", true);

      if (providerError) throw new Error(providerError.message);

      // Filter providers with offer_tasks_enabled=true in sync_config
      providerSlugs = (providers || [])
        .filter((p: any) => {
          const syncConfig = p.sync_config || {};
          return syncConfig.offer_tasks_enabled === true;
        })
        .map((p: any) => p.slug);

      // No fallback - if no providers are flagged, return empty list
    }

    let query = db
      .from("offers")
      .select(`
        id,
        title,
        external_offer_id,
        reward_amount,
        network_payout,
        countries,
        devices,
        expires_at,
        is_active,
        offer_providers!inner (slug, name)
      `)
      .eq("is_active", true)
      .in("offer_providers.slug", providerSlugs);

    // Search by title
    if (data.query) {
      query = query.ilike("title", `%${data.query}%`);
    }

    query = query
      .order("network_payout", { ascending: false })
      .limit(data.limit);

    const { data: offers, error } = await query;

    if (error) throw new Error(error.message);

    // Check which offers already have tasks
    const { data: existingTasks } = await db
      .from("offer_tasks")
      .select("offer_id");

    const taskedOfferIds = new Set((existingTasks || []).map((t: any) => t.offer_id));

    return (offers || []).map((offer: any) => ({
      ...offer,
      has_task: taskedOfferIds.has(offer.id),
    }));
  });

/**
 * Admin "Task preview mode" switch (per admin). Both functions are admin-only on the server.
 */
export const getOfferTaskPreviewMode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => data as {})
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { readOfferTaskPreviewFlag } = await import("./offer-tasks/preview.server");
    return { enabled: await readOfferTaskPreviewFlag(context.userId) };
  });

export const setOfferTaskPreviewMode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ enabled: z.boolean() }).parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);
    const { writeOfferTaskPreviewFlag } = await import("./offer-tasks/preview.server");
    await writeOfferTaskPreviewFlag(context.userId, data.enabled);
    return { enabled: data.enabled };
  });
