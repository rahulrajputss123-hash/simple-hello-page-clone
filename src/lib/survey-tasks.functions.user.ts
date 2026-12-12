/**
 * Survey Tasks User Functions
 * 
 * Client-accessible functions for fetching and starting survey tasks.
 * Includes geo/device filtering and slot enforcement.
 */

import { createServerFn } from "@tanstack/react-start";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (t: string) => any };

/**
 * Get survey tasks for the user (geo/device/slot filtered)
 * Returns tasks with eligibility info
 */
export const getSurveyTasks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => data as {})
  .handler(async ({ context }) => {
    // Determine user's country using same logic as offers
    const { detectCountryFromRequest } = await import("./offers/geo.server");
    const { getUserCountry } = await import("./profile.server");

    let userCountry = detectCountryFromRequest();
    let countrySource: "header" | "profile" | "none" = userCountry ? "header" : "none";

    if (!userCountry) {
      userCountry = await getUserCountry(context.userId);
      countrySource = userCountry ? "profile" : "none";
    }

    // Get user's device from profile
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("device_type")
      .eq("id", context.userId)
      .maybeSingle();

    const userDevice = profile?.device_type || null;

    // Fetch all active survey tasks
    const { data: tasks, error } = await db
      .from("survey_tasks")
      .select("*")
      .eq("is_active", true);

    if (error) throw new Error(error.message);
    if (!tasks) return [];

    // Check which tasks user has already completed today
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { data: todayCompletions } = await context.supabase
      .from("survey_task_completions")
      .select("survey_task_id")
      .eq("user_id", context.userId)
      .eq("status", "completed")
      .gte("completed_at", startOfDay.toISOString());

    const completedTaskIds = new Set(
      (todayCompletions || []).map((c: any) => c.survey_task_id)
    );

    // Get slot usage for tasks with max_slots
    const tasksWithSlots = tasks.filter((t: any) => t.max_slots !== null && t.max_slots > 0);
    const slotUsage = new Map<string, number>();

    for (const task of tasksWithSlots) {
      const { count } = await db
        .from("survey_task_completions")
        .select("*", { count: "exact", head: true })
        .eq("survey_task_id", task.id)
        .eq("status", "completed");

      slotUsage.set(task.id, count || 0);
    }

    // Filter and enrich tasks
    const eligibleTasks = tasks
      .filter((task: any) => {
        // Check daily limit
        if (task.daily_limit > 0 && completedTaskIds.has(task.id)) {
          return false;
        }

        // Check max slots
        if (task.max_slots !== null && task.max_slots > 0) {
          const used = slotUsage.get(task.id) || 0;
          if (used >= task.max_slots) {
            return false;
          }
        }

        // Check geo restrictions
        // Rule: empty countries array = worldwide (allowed for everyone)
        //       otherwise user's country (uppercase) must be in the array
        //       if user country is unknown (null) and task has restricted list, HIDE (fail closed)
        const taskCountries = task.countries || [];
        const hasCountryRestriction = Array.isArray(taskCountries) && taskCountries.length > 0;

        if (hasCountryRestriction) {
          if (!userCountry) {
            console.log("[survey-tasks] geo", {
              taskId: task.id,
              taskCountries,
              userCountry: null,
              source: countrySource,
              shown: false,
            });
            return false;
          }

          const userCountryUpper = userCountry.toUpperCase();
          const allowed = taskCountries.includes(userCountryUpper);

          console.log("[survey-tasks] geo", {
            taskId: task.id,
            taskCountries,
            userCountry: userCountryUpper,
            source: countrySource,
            shown: allowed,
          });

          if (!allowed) return false;
        } else {
          console.log("[survey-tasks] geo", {
            taskId: task.id,
            taskCountries,
            userCountry: userCountry || null,
            source: countrySource,
            shown: true,
          });
        }

        // Check device restrictions (empty array = all devices)
        const taskDevices = task.devices || [];
        if (taskDevices.length > 0 && userDevice) {
          const normalizedDevices = taskDevices.map((d: string) => d.toLowerCase());
          const normalizedUserDevice = userDevice.toLowerCase();

          const matches =
            normalizedDevices.includes(normalizedUserDevice) ||
            (normalizedUserDevice === "android" && normalizedDevices.includes("mobile")) ||
            (normalizedUserDevice === "ios" && normalizedDevices.includes("mobile"));

          if (!matches) return false;
        }

        return true;
      })
      .map((task: any) => {
        const slotsUsed = slotUsage.get(task.id) || 0;
        const slotsLeft = task.max_slots ? Math.max(0, task.max_slots - slotsUsed) : null;

        return {
          id: task.id,
          title: task.title,
          description: task.description || "Complete surveys and earn a fixed reward",
          network: task.network,
          reward_amount: task.reward_amount,
          daily_limit: task.daily_limit,
          estimated_minutes: task.estimated_minutes,
          display_mode: task.display_mode,
          steps: Array.isArray(task.steps) ? task.steps : [],
          countries: task.countries || [],
          devices: task.devices || [],
          slots_left: slotsLeft,
          max_slots: task.max_slots,
        };
      });

    return eligibleTasks;
  });

/**
 * Check if user can start a survey task (eligibility check before opening URL)
 */
export const checkSurveyTaskEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    const { canStartSurveyTask } = await import("./survey-tasks.server");
    return await canStartSurveyTask(context.userId, data.taskId);
  });

/**
 * Start a survey task - creates token and returns offerwall URL
 * Logs the start attempt with display_mode
 */
export const startSurveyTaskFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    // Get task to check display_mode for logging
    const { data: task } = await db
      .from("survey_tasks")
      .select("display_mode")
      .eq("id", data.taskId)
      .maybeSingle();

    // Log the start attempt
    try {
      const { logAutomation } = await import("./automation/logs.server");
      await logAutomation({
        eventType: "survey_task_start",
        status: "initiated",
        source: "survey_tasks",
        userId: context.userId,
        message: "Survey task start initiated",
        referenceId: data.taskId,
        context: {
          display_mode: task?.display_mode || "unknown",
        },
      });
    } catch (err) {
      console.error("[survey-tasks] Failed to log start initiation:", err);
    }

    const { startSurveyTask } = await import("./survey-tasks.server");
    return await startSurveyTask(context.userId, data.taskId);
  });
