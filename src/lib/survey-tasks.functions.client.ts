/**
 * Survey Tasks Client Functions
 */

import { createServerFn } from "@tanstack/react-start";
import { requireUser } from "./auth.server";
import { listActiveSurveyTasks, canStartSurveyTask, startSurveyTask } from "./survey-tasks.server";
import { z } from "zod";

export const getSurveyTasks = createServerFn({ method: "POST" })
  .validator((data: unknown) => data as {})
  .handler(async () => {
    return await listActiveSurveyTasks();
  });

export const checkSurveyTaskEligibility = createServerFn({ method: "POST" })
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    const user = await requireUser(context);
    return await canStartSurveyTask(user.id, data.taskId);
  });

export const startSurveyTaskFn = createServerFn({ method: "POST" })
  .validator((data: unknown) => z.object({ taskId: z.string() }).parse(data))
  .handler(async ({ context, data }) => {
    const user = await requireUser(context);
    return await startSurveyTask(user.id, data.taskId);
  });
