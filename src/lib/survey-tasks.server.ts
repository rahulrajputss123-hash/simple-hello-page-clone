/**
 * Survey Tasks Server Functions
 * 
 * Reuses quest network token machinery for auto-approved survey microtasks.
 * Users complete CPX/TheoremReach surveys and get a fixed reward (not the survey payout).
 */

import crypto from "crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (t: string) => any };

export type SurveyTask = {
  id: string;
  title: string;
  network: "cpx" | "theoremreach";
  reward_amount: number;
  is_active: boolean;
  daily_limit: number;
};

/**
 * List active survey tasks for microtask page
 */
export async function listActiveSurveyTasks(): Promise<SurveyTask[]> {
  const { data, error } = await db
    .from("survey_tasks")
    .select("*")
    .eq("is_active", true)
    .order("reward_amount", { ascending: false });

  if (error) {
    console.error("[survey tasks] Failed to list tasks:", error);
    return [];
  }

  return data || [];
}

/**
 * Check if user can start a survey task (daily limit check)
 */
export async function canStartSurveyTask(
  userId: string,
  taskId: string,
): Promise<{ allowed: boolean; reason?: string; completionsToday?: number; dailyLimit?: number }> {
  // Get task
  const { data: task } = await db
    .from("survey_tasks")
    .select("*")
    .eq("id", taskId)
    .eq("is_active", true)
    .maybeSingle();

  if (!task) {
    return { allowed: false, reason: "Task not found or inactive" };
  }

  // Check daily limit (0 = unlimited)
  if (task.daily_limit === 0) {
    return { allowed: true };
  }

  // Count completions today (UTC day)
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count, error } = await db
    .from("survey_task_completions")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("survey_task_id", taskId)
    .eq("status", "completed")
    .gte("completed_at", startOfDay.toISOString());

  if (error) {
    console.error("[survey tasks] Failed to count completions:", error);
    return { allowed: false, reason: "Failed to check daily limit" };
  }

  const completionsToday = count || 0;

  if (completionsToday >= task.daily_limit) {
    return {
      allowed: false,
      reason: "Daily limit reached",
      completionsToday,
      dailyLimit: task.daily_limit,
    };
  }

  return { allowed: true, completionsToday, dailyLimit: task.daily_limit };
}

/**
 * Start a survey task - creates a one-time token and returns offerwall URL
 */
export async function startSurveyTaskImpl(
  userId: string,
  taskId: string,
): Promise<{ url?: string; error?: string }> {
  // Check if allowed
  const canStart = await canStartSurveyTask(userId, taskId);
  if (!canStart.allowed) {
    return { error: canStart.reason || "Cannot start task" };
  }

  // Get task
  const { data: task } = await db
    .from("survey_tasks")
    .select("*")
    .eq("id", taskId)
    .eq("is_active", true)
    .maybeSingle();

  if (!task) {
    return { error: "Task not found or inactive" };
  }

  // Map network to provider slug (survey_tasks stores "cpx" or "theoremreach")
  const providerSlug = task.network === "cpx" ? "cpxresearch" : "theoremreach";

  // Get provider from sdk_offerwall_providers
  const { data: provider, error: providerError } = await db
    .from("sdk_offerwall_providers")
    .select("*")
    .eq("slug", providerSlug)
    .eq("enabled", true)
    .maybeSingle();

  if (providerError || !provider) {
    console.error(`[survey tasks] Provider ${providerSlug} not found or disabled:`, providerError);
    return { error: `Survey provider "${providerSlug}" not available` };
  }

  // Create or reuse token (one token per user+task+provider) using upsert
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

  // Generate token
  const randomBytes = crypto.getRandomValues(new Uint8Array(18));
  const base64 = Buffer.from(randomBytes).toString("base64url").substring(0, 24);
  const token = `st_${base64}`; // "st" = survey task

  // Upsert: insert or update expires_at if conflict on (user_id, survey_task_id, provider_id)
  const { error: tokenError } = await db.from("quest_network_tokens").upsert(
    {
      token,
      user_id: userId,
      session_id: null, // No quest session
      provider_id: provider.id,
      quest_key: `survey_task:${taskId}`, // Quest key for grouping
      survey_task_id: taskId,
      kind: "survey_task",
      expires_at: expiresAt.toISOString(),
    } as any,
    {
      onConflict: "user_id,survey_task_id,provider_id",
      ignoreDuplicates: false,
    }
  );

  if (tokenError) {
    console.error("[survey tasks] Failed to upsert token:", tokenError);
    return { error: "Failed to create survey token" };
  }

  // Build offerwall URL using the existing buildQuestOfferwallUrl function
  try {
    const { buildQuestOfferwallUrl } = await import("./quests.server");
    const url = await buildQuestOfferwallUrl(token, provider);
    return { url };
  } catch (err) {
    console.error(`[survey tasks] Failed to build URL for provider ${providerSlug}:`, err);
    return { error: `Failed to generate survey URL for "${providerSlug}"` };
  }
}

/**
 * Get user's survey task completion count for today
 */
export async function getSurveyTaskCompletionsToday(
  userId: string,
  taskId: string,
): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count } = await db
    .from("survey_task_completions")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("survey_task_id", taskId)
    .eq("status", "completed")
    .gte("completed_at", startOfDay.toISOString());

  return count || 0;
}

/**
 * Client-accessible functions
 */

export async function startSurveyTask(userId: string, taskId: string) {
  return await startSurveyTaskImpl(userId, taskId);
}
