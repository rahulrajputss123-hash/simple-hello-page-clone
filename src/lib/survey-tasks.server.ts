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
  description: string | null;
  steps: string[];
  estimated_minutes: number | null;
  max_slots: number | null;
  countries: string[];
  devices: string[];
  display_mode: "classic" | "microtask";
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
 * Check if user can start a survey task (daily limit and slot limit checks)
 */
export async function canStartSurveyTask(
  userId: string,
  taskId: string,
): Promise<{ 
  allowed: boolean; 
  reason?: string; 
  completionsToday?: number; 
  dailyLimit?: number;
  slotsUsed?: number;
  maxSlots?: number;
}> {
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

  // Check max slots (total completions across all users)
  if (task.max_slots !== null && task.max_slots > 0) {
    const { count: totalCompletions } = await db
      .from("survey_task_completions")
      .select("*", { count: "exact", head: true })
      .eq("survey_task_id", taskId)
      .eq("status", "completed");

    const slotsUsed = totalCompletions || 0;

    if (slotsUsed >= task.max_slots) {
      return {
        allowed: false,
        reason: "All slots filled",
        slotsUsed,
        maxSlots: task.max_slots,
      };
    }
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
 * Logs the start event with display_mode for analytics
 */
export async function startSurveyTaskImpl(
  userId: string,
  taskId: string,
): Promise<{ url?: string; error?: string }> {
  // Check if allowed
  const canStart = await canStartSurveyTask(userId, taskId);
  if (!canStart.allowed) {
    // Log failed attempt
    await logStartAttempt(userId, taskId, false, canStart.reason || "eligibility_check_failed");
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
    await logStartAttempt(userId, taskId, false, "task_not_found");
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
    
    // Log successful start
    await logStartAttempt(userId, taskId, true, null, task.display_mode);
    
    return { url };
  } catch (err) {
    console.error(`[survey tasks] Failed to build URL for provider ${providerSlug}:`, err);
    await logStartAttempt(userId, taskId, false, "url_generation_failed");
    return { error: `Failed to generate survey URL for "${providerSlug}"` };
  }
}

/**
 * Log survey task start attempt for analytics
 */
async function logStartAttempt(
  userId: string,
  taskId: string,
  success: boolean,
  errorReason: string | null,
  displayMode?: string,
): Promise<void> {
  try {
    const { logAutomation } = await import("./automation/logs.server");
    await logAutomation({
      eventType: "survey_task_start",
      status: success ? "success" : "error",
      source: "survey_tasks",
      userId,
      message: success 
        ? "Survey task started successfully" 
        : `Survey task start failed: ${errorReason}`,
      referenceId: taskId,
      context: {
        display_mode: displayMode,
        error_reason: errorReason,
      },
    });
  } catch (err) {
    // Don't fail the start flow if logging fails
    console.error("[survey tasks] Failed to log start attempt:", err);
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
