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
          external_offer_id,
          network_payout,
          reward_amount,
          countries,
          devices,
          expires_at,
          is_active,
          offer_providers (slug, name)
        )
      `)
      .order("created_at", { ascending: false });

    if (error) throw new Error(error.message);

    // Get completion counts separately
    const tasksWithCounts = await Promise.all(
      (data || []).map(async (task: any) => {
        const { count } = await db
          .from("offer_task_completions")
          .select("*", { count: "exact", head: true })
          .eq("offer_task_id", task.id);

        return {
          ...task,
          completions_count: count || 0,
        };
      })
    );

    return tasksWithCounts;
  });

/**
 * Create or update offer task (admin only)
 */
const saveOfferTaskSchema = z.object({
  id: z.string().optional(),
  offerId: z.string(),
  titleOverride: z.string().optional(),
  rewardAmount: z.number().min(0.01),
  isActive: z.boolean(),
});

export const saveOfferTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => saveOfferTaskSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const payload = {
      offer_id: data.offerId,
      title_override: data.titleOverride || null,
      reward_amount: data.rewardAmount,
      is_active: data.isActive,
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

    // Get user's device from profile
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("device_type")
      .eq("id", context.userId)
      .maybeSingle();

    const userDevice = profile?.device_type || null;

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

    // Filter and enrich tasks
    const eligibleTasks = tasks
      .filter((task: any) => {
        const offer = task.offers;
        if (!offer) return false;

        // Check if offer is active
        if (!offer.is_active) return false;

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
 * This runs on the server when user clicks Start to prevent hidden tasks from being started via API
 */
const validateOfferTaskEligibilitySchema = z.object({
  taskId: z.string(),
});

export const validateOfferTaskEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => validateOfferTaskEligibilitySchema.parse(data))
  .handler(async ({ context, data }) => {
    // Determine user's country using same logic as getActiveOfferTasks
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

    // Fetch task with offer details
    const { data: task, error } = await db
      .from("offer_tasks")
      .select(`
        *,
        offers (
          id,
          countries,
          devices,
          expires_at,
          is_active
        )
      `)
      .eq("id", data.taskId)
      .eq("is_active", true)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!task) return { error: "Task not found or inactive" };

    const offer = task.offers;
    if (!offer) return { error: "Offer not found" };

    // Check if offer is active
    if (!offer.is_active) {
      return { error: "Offer is no longer active" };
    }

    // Check if expired
    if (offer.expires_at && new Date(offer.expires_at) < new Date()) {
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
        return { error: "This offer is not available on your device" };
      }
    }

    return { error: null };
  });

/**
 * Search offers for admin task creation
 * Returns Torox/Gemiad offers with network payout for margin analysis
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
        offer_providers (slug, name)
      `)
      .eq("is_active", true);

    // Filter by provider (default: Torox and Gemiad only)
    const providers = data.providerSlugs || ["torox", "gemiad"];
    query = query.in("offer_providers.slug", providers);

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
