/**
 * Offer Tasks User Functions
 * 
 * Client-accessible functions for fetching and starting offer tasks.
 * Includes geo/device filtering, slot enforcement, and content fallback.
 */

import { createServerFn } from "@tanstack/react-start";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (t: string) => any };

/**
 * Get offer tasks for the user (geo/device/slot filtered)
 * Returns tasks with content fallback from network offers
 */
export const getOfferTasks = createServerFn({ method: "POST" })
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

    // Fetch all active offer tasks with network offer details
    const { data: tasks, error } = await db
      .from("offer_tasks")
      .select(`
        *,
        offers (
          id,
          title,
          description,
          requirements,
          countries,
          devices,
          is_active,
          icon,
          image_url,
          click_url,
          external_offer_id,
          payout_mode,
          offer_providers (
            slug,
            name
          )
        )
      `)
      .eq("is_active", true);

    if (error) {
      console.error("[offer-tasks] query failed", error);
      throw new Error(error.message);
    }
    if (!tasks) return [];
    
    // Also filter out tasks whose network offer is not active
    const activeTasks = tasks.filter((t: any) => {
      const offer = t.offers;
      return offer && offer.is_active === true;
    });

    // Check which tasks user has already completed
    const { data: completions } = await context.supabase
      .from("offer_task_completions")
      .select("offer_task_id")
      .eq("user_id", context.userId)
      .eq("status", "completed");

    const completedTaskIds = new Set(
      (completions || []).map((c: any) => c.offer_task_id)
    );

    // Get slot usage for tasks with max_slots
    const tasksWithSlots = activeTasks.filter((t: any) => t.max_slots !== null && t.max_slots > 0);
    const slotUsage = new Map<string, number>();

    for (const task of tasksWithSlots) {
      const { count } = await db
        .from("offer_task_completions")
        .select("*", { count: "exact", head: true })
        .eq("offer_task_id", task.id)
        .eq("status", "completed");

      slotUsage.set(task.id, count || 0);
    }

    // Filter and enrich tasks
    const eligibleTasks = activeTasks
      .filter((task: any) => {
        // Skip if already completed
        if (completedTaskIds.has(task.id)) {
          return false;
        }

        // Check max slots
        if (task.max_slots !== null && task.max_slots > 0) {
          const used = slotUsage.get(task.id) || 0;
          if (used >= task.max_slots) {
            return false;
          }
        }

        // Content fallback for filtering
        const offer = task.offers;
        const taskCountries = task.countries && task.countries.length > 0 
          ? task.countries 
          : (offer?.countries || []);
        const taskDevices = task.devices && task.devices.length > 0 
          ? task.devices 
          : (offer?.devices ? (Array.isArray(offer.devices) ? offer.devices : [offer.devices]) : []);

        // Check geo restrictions (same fail-closed logic as survey tasks)
        const hasCountryRestriction = Array.isArray(taskCountries) && taskCountries.length > 0;

        if (hasCountryRestriction) {
          if (!userCountry) {
            console.log("[offer-tasks] geo", {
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

          console.log("[offer-tasks] geo", {
            taskId: task.id,
            taskCountries,
            userCountry: userCountryUpper,
            source: countrySource,
            shown: allowed,
          });

          if (!allowed) return false;
        } else {
          console.log("[offer-tasks] geo", {
            taskId: task.id,
            taskCountries,
            userCountry: userCountry || null,
            source: countrySource,
            shown: true,
          });
        }

        // Check device restrictions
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
        const offer = task.offers;
        const slotsUsed = slotUsage.get(task.id) || 0;
        const slotsLeft = task.max_slots ? Math.max(0, task.max_slots - slotsUsed) : null;

        // Content fallback: task fields override offer fields
        const title = task.title_override || offer?.title || "Network Offer";
        const description = task.description || offer?.description || "";
        
        // Steps: always return string[] to avoid .map crashes
        let steps: string[] = [];
        if (task.steps && Array.isArray(task.steps) && task.steps.length > 0) {
          steps = task.steps;
        } else if (offer?.requirements && typeof offer.requirements === 'string' && offer.requirements.trim()) {
          // Split requirements text by newlines, or wrap as single item
          const reqText = offer.requirements.trim();
          steps = reqText.includes('\n') 
            ? reqText.split('\n').filter(s => s.trim())
            : [reqText];
        }
        
        const countries = task.countries && task.countries.length > 0 
          ? task.countries 
          : (offer?.countries || []);
        const devices = task.devices && task.devices.length > 0 
          ? task.devices 
          : (offer?.devices ? (Array.isArray(offer.devices) ? offer.devices : [offer.devices]) : []);

        return {
          id: task.id,
          offer_id: task.network_offer_id,
          title,
          description,
          icon: offer?.icon || null,
          image_url: offer?.image_url || null,
          reward_amount: task.reward_amount,
          click_url: offer?.click_url || null,
          external_offer_id: offer?.external_offer_id || null,
          provider_slug: offer?.offer_providers?.slug || null,
          provider_name: offer?.offer_providers?.name || null,
          payout_mode: offer?.payout_mode || null,
          steps,
          estimated_minutes: task.estimated_minutes,
          display_mode: task.display_mode,
          countries,
          devices,
          slots_left: slotsLeft,
          max_slots: task.max_slots,
          network_offer_id: task.network_offer_id,
        };
      });

    // Log classic vs microtask counts for debugging
    const classicTasks = eligibleTasks.filter((t: any) => t.display_mode === "classic");
    const microtaskTasks = eligibleTasks.filter((t: any) => t.display_mode === "microtask");
    
    console.log("[offer-tasks] classic", {
      count: classicTasks.length,
      ids: classicTasks.map((t: any) => t.id),
    });
    
    console.log("[offer-tasks] microtask", {
      count: microtaskTasks.length,
      ids: microtaskTasks.map((t: any) => t.id),
    });

    return eligibleTasks;
  });

/**
 * Check if user can start an offer task (eligibility check)
 */
export const checkOfferTaskEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    const { validateOfferTaskEligibility } = await import("./offer-tasks.server");
    const result = await validateOfferTaskEligibility(context.userId, data.taskId);
    return result;
  });

/**
 * Start an offer task - generates click URL with tracking
 * Logs the start attempt with display_mode
 */
export const startOfferTaskFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    // Get task to check display_mode for logging
    const { data: task } = await db
      .from("offer_tasks")
      .select("display_mode")
      .eq("id", data.taskId)
      .maybeSingle();

    // Log the start attempt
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

    // Generate click URL and return
    const { getOfferTaskClickUrl } = await import("./offer-tasks.server");
    const clickUrl = await getOfferTaskClickUrl(context.userId, data.taskId);
    
    // Log success
    try {
      const { logAutomation } = await import("./automation/logs.server");
      await logAutomation({
        eventType: "offer_task_start",
        status: "success",
        source: "offer_tasks",
        userId: context.userId,
        message: "Offer task click URL generated",
        referenceId: data.taskId,
        context: {
          display_mode: task?.display_mode || "unknown",
        },
      });
    } catch (err) {
      console.error("[offer-tasks] Failed to log start success:", err);
    }

    return { url: clickUrl };
  });
