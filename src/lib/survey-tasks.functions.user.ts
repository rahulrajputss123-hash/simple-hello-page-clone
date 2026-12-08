/**
 * Survey Tasks Client Functions
 */

import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { listActiveSurveyTasks, canStartSurveyTask, startSurveyTask } from "./survey-tasks.server";
import { z } from "zod";

export const getSurveyTasks = createServerFn({ method: "POST" })
  .validator((data: unknown) => data as {})
  .handler(async () => {
    return await listActiveSurveyTasks();
  });

export const checkSurveyTaskEligibility = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    return await canStartSurveyTask(context.userId, data.taskId);
  });

export const startSurveyTaskFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    return await startSurveyTask(context.userId, data.taskId);
  });
