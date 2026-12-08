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
    // Get user's country and device from profile or IP
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("country, device_type")
      .eq("id", context.userId)
      .maybeSingle();

    const userCountry = profile?.country || null;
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

        // Check geo restrictions (empty array or null = worldwide)
        if (offer.countries && offer.countries.length > 0 && userCountry) {
          if (!offer.countries.includes(userCountry)) return false;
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
        expires_at: task.offers.expires_at,
      }));

    return eligibleTasks;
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
