import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withServerTiming } from "@/lib/server-timing-middleware";

/**
 * Phase 2 — client-callable advertiser functions. Thin: validation here,
 * everything else in ./marketplace/advertiser.server.ts (service role).
 * Money never moves from these functions; see processRazorpayWebhook.
 */

export const getAdvertiserOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getAdvertiserOverview", async ({ context }) => {
    const { getOverviewImpl } = await import("./marketplace/advertiser.server");
    return getOverviewImpl(context.userId);
  }));

export const becomeAdvertiser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { becomeAdvertiserInput } = await import("./marketplace/advertiser.server");
    return becomeAdvertiserInput.parse(input);
  })
  .handler(withServerTiming("becomeAdvertiser", async ({ data, context }) => {
    const { becomeAdvertiserImpl } = await import("./marketplace/advertiser.server");
    return becomeAdvertiserImpl(context.userId, data);
  }));

export const updateAdvertiserProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { updateAdvertiserProfileInput } = await import("./marketplace/advertiser.server");
    return updateAdvertiserProfileInput.parse(input);
  })
  .handler(withServerTiming("updateAdvertiserProfile", async ({ data, context }) => {
    const { updateAdvertiserProfileImpl } = await import("./marketplace/advertiser.server");
    return updateAdvertiserProfileImpl(context.userId, data);
  }));

export const createDeposit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ amountUsd: z.number().positive().max(100000) }).parse(input),
  )
  .handler(withServerTiming("createDeposit", async ({ data, context }) => {
    const { createDepositImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      return await createDepositImpl(context.userId, data.amountUsd);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const createNowpaymentsDeposit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ amountUsd: z.number().positive().max(100000) }).parse(input),
  )
  .handler(withServerTiming("createNowpaymentsDeposit", async ({ data, context }) => {
    const { createNowpaymentsDepositImpl, DepositError } =
      await import("./marketplace/advertiser.server");
    try {
      return await createNowpaymentsDepositImpl(context.userId, data.amountUsd);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const createQropayDeposit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ amountUsd: z.number().positive().max(100000) }).parse(input),
  )
  .handler(withServerTiming("createQropayDeposit", async ({ data, context }) => {
    const { createQropayDepositImpl, DepositError } =
      await import("./marketplace/advertiser.server");
    try {
      return await createQropayDepositImpl(context.userId, data.amountUsd);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const confirmCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        depositId: z.string().uuid(),
        orderId: z.string().min(1).max(64),
        paymentId: z.string().min(1).max(64),
        signature: z.string().regex(/^[0-9a-f]{64}$/i),
      })
      .parse(input),
  )
  .handler(withServerTiming("confirmCheckout", async ({ data, context }) => {
    const { confirmCheckoutImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      return await confirmCheckoutImpl(context.userId, data);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const abandonDeposit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        depositId: z.string().uuid(),
        reason: z.string().max(200).default("checkout_dismissed"),
      })
      .parse(input),
  )
  .handler(withServerTiming("abandonDeposit", async ({ data, context }) => {
    const { abandonDepositImpl } = await import("./marketplace/advertiser.server");
    await abandonDepositImpl(context.userId, data.depositId, data.reason);
    return { ok: true };
  }));

export const getDepositStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ depositId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("getDepositStatus", async ({ data, context }) => {
    const { getDepositImpl } = await import("./marketplace/advertiser.server");
    return getDepositImpl(context.userId, data.depositId);
  }));

export const listAdvertiserTransactions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listAdvertiserTransactions", async ({ context }) => {
    const { listTransactionsImpl } = await import("./marketplace/advertiser.server");
    return listTransactionsImpl(context.userId);
  }));

// Admin: get marketplace settings for auto-approval configuration
export const getMarketplaceSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getMarketplaceSettings", async ({ context }) => {
    const { getMarketplaceSettingsImpl } = await import("./marketplace/admin.server");
    return getMarketplaceSettingsImpl(context.userId);
  }));

// Admin: update marketplace settings
export const updateMarketplaceSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        auto_approve_enabled: z.boolean().optional(),
        auto_approve_after_minutes: z.number().int().min(1).max(120).optional(),
        auto_approve_skip_first_campaign: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("updateMarketplaceSettings", async ({ data, context }) => {
    const { updateMarketplaceSettingsImpl } = await import("./marketplace/admin.server");
    return updateMarketplaceSettingsImpl(context.userId, data);
  }));

export const listMyCampaigns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listMyCampaigns", async ({ context }) => {
    const { listCampaignsImpl } = await import("./marketplace/advertiser.server");
    return listCampaignsImpl(context.userId);
  }));

export const createCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { createCampaignInput } = await import("./marketplace/advertiser.server");
    return createCampaignInput.parse(input);
  })
  .handler(withServerTiming("createCampaign", async ({ data, context }) => {
    const { createCampaignImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      return await createCampaignImpl(context.userId, data);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const campaignAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        campaignId: z.string().uuid(),
        action: z.enum(["pause", "resume", "submit", "complete", "archive"]),
      })
      .parse(input),
  )
  .handler(withServerTiming("campaignAction", async ({ data, context }) => {
    const { campaignActionImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      const result = await campaignActionImpl(context.userId, data.campaignId, data.action);
      return {
        ok: true,
        status: typeof result["status"] === "string" ? (result["status"] as string) : null,
        released: typeof result["released"] === "number" ? (result["released"] as number) : null,
      };
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const rotateCampaignSecret = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        campaignId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(withServerTiming("rotateCampaignSecret", async ({ data, context }) => {
    const { rotateCampaignSecretImpl, DepositError } =
      await import("./marketplace/advertiser.server");
    try {
      return await rotateCampaignSecretImpl(context.userId, data.campaignId);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const editCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { editCampaignInput } = await import("./marketplace/advertiser.server");
    return editCampaignInput.parse(input);
  })
  .handler(withServerTiming("editCampaign", async ({ data, context }) => {
    const { editCampaignImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      return await editCampaignImpl(context.userId, data);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const addCampaignBudget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => {
    const { addCampaignBudgetInput } = require("./marketplace/advertiser.server");
    return addCampaignBudgetInput.parse(input);
  })
  .handler(withServerTiming("addCampaignBudget", async ({ data, context }) => {
    const { addCampaignBudgetImpl, DepositError } = await import("./marketplace/advertiser.server");
    try {
      return await addCampaignBudgetImpl(context.userId, data);
    } catch (err) {
      if (err instanceof DepositError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const getCampaignResults = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ campaignId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("getCampaignResults", async ({ data, context }) => {
    const { getCampaignResultsImpl } = await import("./marketplace/advertiser.server");
    return getCampaignResultsImpl(context.userId, data.campaignId);
  }));

export const getCampaignForEdit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ campaignId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("getCampaignForEdit", async ({ data, context }) => {
    const { getCampaignForEditImpl } = await import("./marketplace/advertiser.server");
    return getCampaignForEditImpl(context.userId, data.campaignId);
  }));

export const getCampaignForEarner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ campaignId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("getCampaignForEarner", async ({ data, context }) => {
    const { getCampaignForEarnerImpl } = await import("./marketplace/publisher.server");
    return getCampaignForEarnerImpl(context.userId, data.campaignId);
  }));

/* ---------------------------------------------------------------- publisher */

export const listActiveCampaigns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listActiveCampaigns", async ({ context }) => {
    const { listActiveCampaignsImpl } = await import("./marketplace/publisher.server");
    return listActiveCampaignsImpl(context.userId);
  }));

export const listMySubmissions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listMySubmissions", async ({ context }) => {
    const { listMySubmissionsImpl } = await import("./marketplace/publisher.server");
    return listMySubmissionsImpl(context.userId);
  }));

export const submitProof = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { submitProofInput } = await import("./marketplace/publisher.server");
    return submitProofInput.parse(input);
  })
  .handler(withServerTiming("submitProof", async ({ data, context }) => {
    const { submitProofImpl, SubmissionError } = await import("./marketplace/publisher.server");
    try {
      return await submitProofImpl(context.userId, data);
    } catch (err) {
      if (err instanceof SubmissionError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const submitProofForCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { submitProofForCampaignInput } = await import("./marketplace/publisher.server");
    return submitProofForCampaignInput.parse(input);
  })
  .handler(withServerTiming("submitProofForCampaign", async ({ data, context }) => {
    const { submitProofForCampaignImpl, SubmissionError } =
      await import("./marketplace/publisher.server");
    try {
      return await submitProofForCampaignImpl(context.userId, data);
    } catch (err) {
      if (err instanceof SubmissionError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const requestCampaignProofUploadUrls = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      campaignId: z.string().uuid(),
      fileCount: z.number().int().min(0).max(5),
    }).parse(input),
  )
  .handler(withServerTiming("requestCampaignProofUploadUrls", async ({ data, context }) => {
    const { requestCampaignProofUploadUrlsImpl } = await import("./marketplace/publisher.server");
    return requestCampaignProofUploadUrlsImpl(context.userId, data.campaignId, data.fileCount);
  }));

export const appealSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(async (input: unknown) => {
    const { appealSubmissionInput } = await import("./marketplace/publisher.server");
    return appealSubmissionInput.parse(input);
  })
  .handler(withServerTiming("appealSubmission", async ({ data, context }) => {
    const { appealSubmissionImpl, SubmissionError } =
      await import("./marketplace/publisher.server");
    try {
      await appealSubmissionImpl(context.userId, data);
      return { ok: true };
    } catch (err) {
      if (err instanceof SubmissionError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

/* -------------------------------------------------------------------- admin */

export const listPendingCampaigns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listPendingCampaigns", async () => {
    const { listPendingCampaignsImpl } = await import("./marketplace/admin.server");
    return listPendingCampaignsImpl();
  }));

export const listPendingProofs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listPendingProofs", async () => {
    const { listPendingProofsImpl } = await import("./marketplace/admin.server");
    return listPendingProofsImpl();
  }));

export const reviewCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        campaignId: z.string().uuid(),
        decision: z.enum(["approved", "rejected"]),
        note: z.string().min(5).max(500), // Note is required (not nullable)
      })
      .parse(input),
  )
  .handler(withServerTiming("reviewCampaign", async ({ data, context }) => {
    const { reviewCampaignImpl, AdminActionError } = await import("./marketplace/admin.server");
    try {
      await reviewCampaignImpl(context.userId, data.campaignId, data.decision, data.note);
      return { ok: true };
    } catch (err) {
      if (err instanceof AdminActionError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

export const reviewProof = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        submissionId: z.string().uuid(),
        role: z.enum(["admin", "advertiser"]).default("admin"),
        decision: z.enum(["approved", "rejected"]),
        reason: z.string().min(10).max(500).nullable(), // Required if rejecting
      })
      .parse(input),
  )
  .handler(withServerTiming("reviewProof", async ({ data, context }) => {
    const { reviewProofImpl, AdminActionError } = await import("./marketplace/admin.server");
    try {
      await reviewProofImpl(
        context.userId,
        data.submissionId,
        data.role,
        data.decision,
        data.reason,
      );
      return { ok: true };
    } catch (err) {
      if (err instanceof AdminActionError) throw new Error(`${err.code}: ${err.message}`);
      throw err;
    }
  }));

/* ----------------------------------------------------------- conversions */

export const startCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        campaignId: z.string().uuid(),
        userAgent: z.string().max(500).nullable(),
      })
      .parse(input),
  )
  .handler(withServerTiming("startCampaign", async ({ data, context }) => {
    const { startCampaignImpl } = await import("./marketplace/publisher.server");
    return startCampaignImpl(context.userId, data.campaignId, data.userAgent);
  }));

// Legacy alias for backward compatibility
export const recordClick = startCampaign;

/* --------------------------------------------------------- role preference */

export const getPreferredRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getPreferredRole", async ({ context }) => {
    const { getPreferredRoleImpl } = await import("./marketplace/role-preference.server");
    return getPreferredRoleImpl(context.userId);
  }));

export const setPreferredRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ role: z.enum(["publisher", "advertiser"]) }).parse(input),
  )
  .handler(withServerTiming("setPreferredRole", async ({ data, context }) => {
    const { setPreferredRoleImpl } = await import("./marketplace/role-preference.server");
    await setPreferredRoleImpl(context.userId, data.role);
    return { ok: true };
  }));

/* ------------------------------------------------------------ categories */

export const listCategories = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listCategories", async () => {
    const { listCategoriesWithSubcategoriesImpl } = await import("./marketplace/categories.server");
    return listCategoriesWithSubcategoriesImpl();
  }));

export const listPendingReviews = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listPendingReviews", async ({ context }) => {
    const { listPendingReviewsImpl } = await import("./marketplace/advertiser.server");
    return listPendingReviewsImpl(context.userId);
  }));

export const reviewSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        submissionId: z.string().uuid(),
        decision: z.enum(["approved", "rejected"]),
        reason: z.string().optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("reviewSubmission", async ({ data, context }) => {
    const { reviewSubmissionImpl } = await import("./marketplace/advertiser.server");
    await reviewSubmissionImpl(context.userId, data.submissionId, data.decision, data.reason);
    return { ok: true };
  }));
