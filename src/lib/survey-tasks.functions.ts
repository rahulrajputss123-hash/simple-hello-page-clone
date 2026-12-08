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

    // Get completion counts separately
    const tasksWithCounts = await Promise.all(
      (data || []).map(async (task: any) => {
        const { count } = await db
          .from("survey_task_completions")
          .select("*", { count: "exact", head: true })
          .eq("survey_task_id", task.id)
          .eq("status", "completed");

        return {
          ...task,
          completions_count: count || 0,
        };
      })
    );

    return tasksWithCounts;
  });

const saveSurveyTaskSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  network: z.enum(["cpx", "theoremreach"]),
  rewardAmount: z.number().min(0.01),
  isActive: z.boolean(),
  dailyLimit: z.number().min(0),
});

export const saveSurveyTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => saveSurveyTaskSchema.parse(data))
  .handler(async ({ context, data }) => {
    const { assertAdmin } = await import("./coinquest.server");
    await assertAdmin(context.supabase, context.userId);

    const payload = {
      title: data.title,
      network: data.network,
      reward_amount: data.rewardAmount,
      is_active: data.isActive,
      daily_limit: data.dailyLimit,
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
