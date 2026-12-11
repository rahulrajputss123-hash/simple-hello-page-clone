/**
 * Survey Tasks Admin Functions
 */

import { createServerFn } from "@tanstack/react-start";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (t: string) => any };

export const listSurveyTasks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => data as {})
  .handler(async ({ context }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { data, error } = await db
      .from("survey_tasks")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) throw new Error(error.message);

    // Get detailed stats for each task
    const tasksWithStats = await Promise.all(
      (data || []).map(async (task: any) => {
        // Total completions (non-reversed)
        const { count: totalCompletions } = await db
          .from("survey_task_completions")
          .select("*", { count: "exact", head: true })
          .eq("survey_task_id", task.id)
          .eq("status", "completed");

        // Count start attempts from automation_logs
        const { count: startAttempts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "survey_task_start");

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
          .from("survey_task_completions")
          .select("id", { count: "exact", head: true })
          .eq("survey_task_id", task.id)
          .eq("display_mode", "classic")
          .eq("status", "completed");

        const { data: microtaskStats } = await db
          .from("survey_task_completions")
          .select("id", { count: "exact", head: true })
          .eq("survey_task_id", task.id)
          .eq("display_mode", "microtask")
          .eq("status", "completed");

        const { count: classicStarts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "survey_task_start")
          .eq("status", "success")
          .contains("context", { display_mode: "classic" });

        const { count: microtaskStarts } = await db
          .from("automation_logs")
          .select("*", { count: "exact", head: true })
          .eq("reference_id", task.id)
          .eq("event_type", "survey_task_start")
          .eq("status", "success")
          .contains("context", { display_mode: "microtask" });

        return {
          ...task,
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

const saveSurveyTaskSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  network: z.enum(["cpx", "theoremreach"]),
  rewardAmount: z.number().min(0.01),
  isActive: z.boolean(),
  dailyLimit: z.number().min(0),
  estimatedMinutes: z.number().int().min(1).optional().nullable(),
  maxSlots: z.number().int().min(1).optional().nullable(),
  countries: z.array(z.string()).optional(),
  devices: z.array(z.enum(["android", "ios", "web"])).optional(),
  displayMode: z.enum(["classic", "microtask"]),
  steps: z.array(z.string()).optional(),
});

export const saveSurveyTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => saveSurveyTaskSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const payload = {
      title: data.title,
      description: data.description || null,
      network: data.network,
      reward_amount: data.rewardAmount,
      is_active: data.isActive,
      daily_limit: data.dailyLimit,
      estimated_minutes: data.estimatedMinutes || null,
      max_slots: data.maxSlots || null,
      countries: data.countries || [],
      devices: data.devices || [],
      display_mode: data.displayMode,
      steps: data.steps || [],
    };

    if (data.id) {
      const { error } = await db
        .from("survey_tasks")
        .update(payload)
        .eq("id", data.id);

      if (error) throw new Error(error.message);
    } else {
      const { error } = await db
        .from("survey_tasks")
        .insert(payload);

      if (error) throw new Error(error.message);
    }

    return { success: true };
  });

export const toggleSurveyTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string(), isActive: z.boolean() }).parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { error } = await db
      .from("survey_tasks")
      .update({ is_active: data.isActive })
      .eq("id", data.id);

    if (error) throw new Error(error.message);

    return { success: true };
  });

export const deleteSurveyTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const { error } = await db
      .from("survey_tasks")
      .delete()
      .eq("id", data.id);

    if (error) throw new Error(error.message);

    return { success: true };
  });
