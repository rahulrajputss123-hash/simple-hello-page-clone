import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { withServerTiming } from "@/lib/server-timing-middleware";

export const ensureProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        name: z.string().trim().max(80).optional(),
        phone: z.string().trim().max(30).optional(),
        referralCode: z.string().trim().max(20).optional(),
        taskReferralCode: z.string().trim().max(50).optional(),
        deviceId: z.string().trim().max(64).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("ensureProfile", async ({ data, context }) => {
    const { ensureProfileImpl } = await import("./coinquest.server");
    return ensureProfileImpl({
      userId: context.userId,
      email: (context.claims["email"] as string | undefined) ?? null,
      request: context.request, // Pass request for IP extraction
      ...data,
    });
  }));

export const completeOnboarding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        name: z.string().trim().min(2).max(80),
        phone: z.string().trim().max(30).optional(),
        deviceId: z.string().trim().max(64).optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("completeOnboarding", async ({ data, context }) => {
    const { completeOnboardingImpl } = await import("./coinquest.server");
    return completeOnboardingImpl(context.userId, data);
  }));

export const startQuest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ questKey: z.string().max(40) }).parse(input))
  .handler(withServerTiming("startQuest", async ({ data, context }) => {
    const { startQuestImpl } = await import("./coinquest.server");
    return startQuestImpl(context.userId, data.questKey);
  }));

export const reportAdWatched = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => 
    z.object({ 
      sessionId: z.string().uuid(),
      provider: z.string().optional()
    }).parse(input)
  )
  .handler(withServerTiming("reportAdWatched", async ({ data, context }) => {
    const { reportAdImpl } = await import("./coinquest.server");
    return reportAdImpl(context.userId, data.sessionId, data.provider);
  }));

export const completeTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ taskId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("completeTask", async ({ data, context }) => {
    const { completeTaskImpl } = await import("./coinquest.server");
    return completeTaskImpl(context.userId, data.taskId);
  }));

export const claimOffer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        offerId: z.string().uuid(),
        proofUrl: z.string().trim().min(1).max(500).optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("claimOffer", async ({ data, context }) => {
    const { claimOfferImpl } = await import("./coinquest.server");
    const { detectCountryFromRequest } = await import("./offers/geo.server");
    const { getUserCountry } = await import("./profile.server");
    
    // Get country from request first, fallback to profile
    let country = detectCountryFromRequest();
    if (!country) {
      country = await getUserCountry(context.userId);
    }
    
    return claimOfferImpl(context.userId, data.offerId, data.proofUrl ?? null, country);
  }));

/** Start an offer claim (for URL+proof workflow) - creates "started" status */
export const startOfferClaim = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ offerId: z.string().uuid() }).parse(input))
  .handler(withServerTiming("startOfferClaim", async ({ data, context }) => {
    const { startOfferClaimImpl } = await import("./coinquest.server");
    const { detectCountryFromRequest } = await import("./offers/geo.server");
    const { getUserCountry } = await import("./profile.server");
    
    // Get country from request first, fallback to profile
    let country = detectCountryFromRequest();
    if (!country) {
      country = await getUserCountry(context.userId);
    }
    
    return startOfferClaimImpl(context.userId, data.offerId, country);
  }));

/** Submit proof for a started offer claim - moves from "started" to "pending" */
export const submitOfferProof = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        offerId: z.string().uuid(),
        proofPath: z.string().trim().min(1).max(500),
      })
      .parse(input),
  )
  .handler(withServerTiming("submitOfferProof", async ({ data, context }) => {
    const { submitOfferProofImpl } = await import("./coinquest.server");
    return submitOfferProofImpl(context.userId, data.offerId, data.proofPath);
  }));

export const createWithdrawal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ amount: z.number().positive().max(100000), payoutMethodId: z.string().uuid() })
      .parse(input),
  )
  .handler(withServerTiming("createWithdrawal", async ({ data, context }) => {
    const { createWithdrawalImpl } = await import("./coinquest.server");
    return createWithdrawalImpl(context.userId, data.amount, data.payoutMethodId);
  }));

export const savePayoutMethod = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        methodType: z.string(),
        label: z.string().trim().max(200),
        holderName: z.string().trim().max(80).nullable().optional(),
        upiId: z.string().trim().max(120).nullable().optional(),
        paypalEmail: z.string().trim().max(200).nullable().optional(),
        accountNumber: z.string().trim().max(60).nullable().optional(),
        countryBankCode: z.string().trim().max(20).nullable().optional(),
        bankName: z.string().trim().max(120).nullable().optional(),
        country: z.string().trim().max(80).nullable().optional(),
        giftCardRecipientEmail: z.string().trim().max(200).nullable().optional(),
        walletAddress: z.string().trim().max(120).nullable().optional(),
        binancePayId: z.string().trim().max(200).nullable().optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("savePayoutMethod", async ({ data, context }) => {
    const { savePayoutMethodImpl } = await import("./coinquest.server");
    return savePayoutMethodImpl(context.userId, data);
  }));

export const cancelWithdrawal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(withServerTiming("cancelWithdrawal", async ({ data, context }) => {
    const { cancelWithdrawalImpl } = await import("./coinquest.server");
    return cancelWithdrawalImpl(context.userId, data.id);
  }));

export const adminOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("adminOverview", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminOverviewImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminOverviewImpl();
  }));

export const adminUpdateWithdrawal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        status: z.enum(["approved", "rejected"]),
        note: z.string().trim().max(300).nullable().optional(),
        referenceId: z.string().trim().max(200).nullable().optional(),
        transactionHash: z.string().trim().max(200).nullable().optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("adminUpdateWithdrawal", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminUpdateWithdrawalImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance"]);
    return adminUpdateWithdrawalImpl(
      context.userId,
      data.id,
      data.status,
      data.note ?? null,
      data.referenceId ?? null,
      data.transactionHash ?? null,
    );
  }));

export const adminUpdateOfferClaim = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        status: z.enum(["approved", "rejected"]),
        note: z.string().trim().max(300).nullable().optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("adminUpdateOfferClaim", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminUpdateOfferClaimImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance"]);
    return adminUpdateOfferClaimImpl(context.userId, data.id, data.status, data.note ?? null);
  }));

export const adminRespondTicket = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        response: z.string().trim().min(2).max(1000),
        status: z.enum(["open", "resolved"]),
      })
      .parse(input),
  )
  .handler(withServerTiming("adminRespondTicket", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminRespondTicketImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return adminRespondTicketImpl(context.userId, data.id, data.response, data.status);
  }));

export const adminSetFlag = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ userId: z.string().uuid(), flagged: z.boolean() }).parse(input),
  )
  .handler(withServerTiming("adminSetFlag", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminSetFlagImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminSetFlagImpl(context.userId, data.userId, data.flagged);
  }));

export const adminAdjustWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        amount: z.number().min(-10000).max(10000),
        reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(200),
      })
      .parse(input),
  )
  .handler(withServerTiming("adminAdjustWallet", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminAdjustWalletImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminAdjustWalletImpl(context.userId, data.userId, data.amount, data.reason);
  }));

/** Account deletion (Amazon/Google app store compliance). */
export const requestAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("requestAccountDeletion", async ({ context }) => {
    const { requestAccountDeletionImpl, AccountDeletionError } =
      await import("./account-deletion.server");
    try {
      return await requestAccountDeletionImpl(context.userId);
    } catch (err) {
      if (err instanceof AccountDeletionError) {
        throw new Error(`${err.code}: ${err.message}`);
      }
      throw err;
    }
  }));

export const transferEarningsToAdvertiser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        amount: z.number().min(5, "Minimum transfer is $5.00").max(1000000),
        idempotencyKey: z.string().min(1).max(100),
      })
      .parse(input),
  )
  .handler(withServerTiming("transferEarningsToAdvertiser", async ({ data, context }) => {
    const { transferEarningsToAdvertiserImpl } = await import("./coinquest.server");
    return transferEarningsToAdvertiserImpl(context.userId, data.amount, data.idempotencyKey);
  }));

export const adminListUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        search: z.string().trim().max(200).optional(),
        flaggedOnly: z.boolean().optional(),
        suspiciousOnly: z.boolean().optional(),
        page: z.number().int().min(1).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("adminListUsers", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListUsersImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListUsersImpl(data);
  }));

export const adminListWithdrawals = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        status: z.enum(["pending", "approved", "rejected", "all"]).optional(),
        page: z.number().int().min(1).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("adminListWithdrawals", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListWithdrawalsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance"]);
    return adminListWithdrawalsImpl(data);
  }));

export const adminListClaims = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        status: z.enum(["pending", "approved", "rejected", "all"]).optional(),
        page: z.number().int().min(1).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("adminListClaims", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListClaimsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance"]);
    return adminListClaimsImpl(data);
  }));

export const adminListTickets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        status: z.enum(["open", "resolved", "all"]).optional(),
        page: z.number().int().min(1).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("adminListTickets", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListTicketsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return adminListTicketsImpl(data);
  }));


// ============================================================================
// WALLET ADJUSTMENT REQUESTS
// ============================================================================

export const createAdjustmentRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        amount: z.number().refine((val) => Math.abs(val) > 100, "Amount must be > $100"),
        reason: z.string().trim().min(5).max(200),
      })
      .parse(input),
  )
  .handler(withServerTiming("createAdjustmentRequest", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { createAdjustmentRequestImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return createAdjustmentRequestImpl(context.userId, data.userId, data.amount, data.reason);
  }));

export const listAdjustmentRequests = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        status: z.enum(["pending", "approved", "rejected"]).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("listAdjustmentRequests", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { listAdjustmentRequestsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return listAdjustmentRequestsImpl(data.status);
  }));

export const approveAdjustmentRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        requestId: z.string().uuid(),
        note: z.string().trim().max(200).optional(),
      })
      .parse(input),
  )
  .handler(withServerTiming("approveAdjustmentRequest", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { approveAdjustmentRequestImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return approveAdjustmentRequestImpl(context.userId, data.requestId, data.note);
  }));

export const rejectAdjustmentRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        requestId: z.string().uuid(),
        note: z.string().trim().min(5).max(200),
      })
      .parse(input),
  )
  .handler(withServerTiming("rejectAdjustmentRequest", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { rejectAdjustmentRequestImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return rejectAdjustmentRequestImpl(context.userId, data.requestId, data.note);
  }));

// ============================================================================
// AUDIT LOG
// ============================================================================

export const adminListAuditLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        adminFilter: z.string().trim().max(100).optional(),
        actionFilter: z.string().trim().max(100).optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        page: z.number().int().min(1).optional(),
      })
      .parse(input ?? {}),
  )
  .handler(withServerTiming("adminListAuditLogs", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListAuditLogsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListAuditLogsImpl({
      adminId: data.adminFilter,
      action: data.actionFilter,
      dateFrom: data.startDate,
      dateTo: data.endDate,
      page: data.page,
    });
  }));

// ============================================================================
// FRAUD SIGNALS
// ============================================================================

export const getWithdrawalFraudSignals = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        withdrawalId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(withServerTiming("getWithdrawalFraudSignals", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getWithdrawalFraudSignalsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance"]);
    return getWithdrawalFraudSignalsImpl(data.withdrawalId);
  }));

export const getUsersWithSameDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        deviceId: z.string().trim().min(1),
      })
      .parse(input),
  )
  .handler(withServerTiming("getUsersWithSameDevice", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getUsersWithSameDeviceImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getUsersWithSameDeviceImpl(data.deviceId);
  }));

// ============================================================================
// STAFF MANAGEMENT
// ============================================================================

export const assignRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        userEmail: z.string().trim().email(),
        role: z.enum(["admin", "finance", "support"]),
      })
      .parse(input),
  )
  .handler(withServerTiming("assignRole", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { assignRoleImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return assignRoleImpl(context.userId, data.userEmail, data.role);
  }));

export const removeRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        role: z.enum(["admin", "finance", "support"]),
      })
      .parse(input),
  )
  .handler(withServerTiming("removeRole", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { removeRoleImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return removeRoleImpl(context.userId, data.userId, data.role);
  }));

export const listStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listStaff", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { listStaffImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return listStaffImpl();
  }));

// ============================================================================
// QUICK REPLIES
// ============================================================================

export const listQuickReplies = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("listQuickReplies", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { listQuickRepliesImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return listQuickRepliesImpl(context.userId);
  }));

export const createQuickReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        title: z.string().trim().min(1).max(100),
        content: z.string().trim().min(1).max(2000),
      })
      .parse(input),
  )
  .handler(withServerTiming("createQuickReply", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { createQuickReplyImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return createQuickReplyImpl(context.userId, data.title, data.content);
  }));

export const updateQuickReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        title: z.string().trim().min(1).max(100),
        content: z.string().trim().min(1).max(2000),
      })
      .parse(input),
  )
  .handler(withServerTiming("updateQuickReply", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { updateQuickReplyImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return updateQuickReplyImpl(context.userId, data.id, data.title, data.content);
  }));

export const deleteQuickReply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid() }).parse(input),
  )
  .handler(withServerTiming("deleteQuickReply", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { deleteQuickReplyImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return deleteQuickReplyImpl(context.userId, data.id);
  }));

// Dashboard Analytics
export const getDashboardSignups = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ days: z.number().int().min(1).max(365) }))
  .handler(withServerTiming("getDashboardSignups", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getDashboardSignupsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getDashboardSignupsImpl(data.days);
  }));

export const getDashboardActiveUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ days: z.number().int().min(1).max(365) }))
  .handler(withServerTiming("getDashboardActiveUsers", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getDashboardActiveUsersImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getDashboardActiveUsersImpl(data.days);
  }));

export const getDashboardRevenuePayout = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ days: z.number().int().min(1).max(365) }))
  .handler(withServerTiming("getDashboardRevenuePayout", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getDashboardRevenuePayoutImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getDashboardRevenuePayoutImpl(data.days);
  }));

export const getDashboardTopOffers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ days: z.number().int().min(1).max(365) }))
  .handler(withServerTiming("getDashboardTopOffers", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getDashboardTopOffersImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getDashboardTopOffersImpl(data.days);
  }));

export const getUserDetail = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ userId: z.string().uuid() }))
  .handler(withServerTiming("getUserDetail", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getUserDetailImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin", "finance", "support"]);
    return getUserDetailImpl(data.userId);
  }));

export const getUserAuditLog = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ userId: z.string().uuid() }))
  .handler(withServerTiming("getUserAuditLog", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { getUserAuditLogImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return getUserAuditLogImpl(data.userId);
  }));


// ============================================================================
// Admin Broadcast Notifications
// ============================================================================

export const sendBroadcastNotification = createServerFn({ method: "POST" })
  .validator((data: { title: string; message: string; activeOnly: boolean }) => data)
  .handler(withServerTiming("sendBroadcastNotification", async (ctx) => {
    const { sendBroadcastNotificationImpl } = await import("@/lib/coinquest.server");
    return sendBroadcastNotificationImpl(ctx, ctx.data);
  }));

// ============================================================================
// Maintenance Mode
// ============================================================================

export const setMaintenanceMode = createServerFn({ method: "POST" })
  .validator((data: { enabled: boolean; message?: string }) => data)
  .handler(withServerTiming("setMaintenanceMode", async (ctx) => {
    const { setMaintenanceModeImpl } = await import("@/lib/coinquest.server");
    return setMaintenanceModeImpl(ctx, ctx.data);
  }));

export const getMaintenanceStatus = createServerFn({ method: "GET" })
  .handler(withServerTiming("getMaintenanceStatus", async (ctx) => {
    const { getMaintenanceStatusImpl } = await import("@/lib/coinquest.server");
    return getMaintenanceStatusImpl(ctx);
  }));

export const checkMaintenanceStatus = createServerFn({ method: "GET" })
  .handler(withServerTiming("checkMaintenanceStatus", async (ctx) => {
    const { checkMaintenanceStatusImpl } = await import("@/lib/coinquest.server");
    return checkMaintenanceStatusImpl(ctx);
  }));

// ============================================================================
// CSV Exports
// ============================================================================

export const exportUsersCsv = createServerFn({ method: "POST" })
  .validator((data: { flaggedOnly?: boolean; activeOnly?: boolean }) => data)
  .handler(withServerTiming("exportUsersCsv", async (ctx) => {
    const { exportUsersCsvImpl } = await import("@/lib/coinquest.server");
    return exportUsersCsvImpl(ctx, ctx.data);
  }));

export const exportTransactionsCsv = createServerFn({ method: "POST" })
  .validator((data: { userId?: string; days?: number }) => data)
  .handler(withServerTiming("exportTransactionsCsv", async (ctx) => {
    const { exportTransactionsCsvImpl } = await import("@/lib/coinquest.server");
    return exportTransactionsCsvImpl(ctx, ctx.data);
  }));

export const exportPayoutsCsv = createServerFn({ method: "POST" })
  .validator((data: { status?: string; days?: number }) => data)
  .handler(withServerTiming("exportPayoutsCsv", async (ctx) => {
    const { exportPayoutsCsvImpl } = await import("@/lib/coinquest.server");
    return exportPayoutsCsvImpl(ctx, ctx.data);
  }));

// ============================================================================
// Task Referral System
// ============================================================================

export const generateTaskReferralLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ taskType: z.enum(["tier1", "all_countries"]) }).parse(input),
  )
  .handler(withServerTiming("generateTaskReferralLink", async ({ data, context }) => {
    const { generateTaskReferralLink } = await import("./coinquest.server");
    return generateTaskReferralLink(context.userId, data.taskType);
  }));

export const getTaskReferralStats = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getTaskReferralStats", async ({ context }) => {
    const { getTaskReferralStatsImpl } = await import("./coinquest.server");
    return getTaskReferralStatsImpl(context.userId);
  }));

export const getTaskReferralFriends = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("getTaskReferralFriends", async ({ context }) => {
    const { getTaskReferralFriendsImpl } = await import("./coinquest.server");
    return getTaskReferralFriendsImpl(context.userId);
  }));

export const adminUpdateTaskReferralConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      taskType: z.enum(["tier1", "all_countries"]),
      enabled: z.boolean().optional(),
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(500).optional(),
      rewardUsd: z.number().positive().max(100).optional(),
      eligibleCountries: z.array(z.string().length(2).toUpperCase()).optional(),
      requireVpnCheck: z.boolean().optional(),
      allowedTypes: z.array(z.enum(["offer_task", "survey_task", "microtask", "quest", "special_task"])).optional(),
      minFriendEarningUsd: z.number().nonnegative().max(100).optional(),
      maxFriendsPerUser: z.number().int().positive().nullable().optional(),
      maxFriendsPerDay: z.number().int().positive().nullable().optional(),
      totalBudgetUsd: z.number().positive().nullable().optional(),
    }).parse(input),
  )
  .handler(withServerTiming("adminUpdateTaskReferralConfig", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminUpdateTaskReferralConfigImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    
    const { taskType, ...updates } = data;
    const mappedUpdates: any = {};
    if (updates.enabled !== undefined) mappedUpdates.enabled = updates.enabled;
    if (updates.title !== undefined) mappedUpdates.title = updates.title;
    if (updates.description !== undefined) mappedUpdates.description = updates.description;
    if (updates.rewardUsd !== undefined) mappedUpdates.reward_usd = updates.rewardUsd;
    if (updates.eligibleCountries !== undefined) mappedUpdates.eligible_countries = updates.eligibleCountries;
    if (updates.requireVpnCheck !== undefined) mappedUpdates.require_vpn_check = updates.requireVpnCheck;
    if (updates.allowedTypes !== undefined) mappedUpdates.allowed_types = updates.allowedTypes;
    if (updates.minFriendEarningUsd !== undefined) mappedUpdates.min_friend_earning_usd = updates.minFriendEarningUsd;
    if (updates.maxFriendsPerUser !== undefined) mappedUpdates.max_friends_per_user = updates.maxFriendsPerUser;
    if (updates.maxFriendsPerDay !== undefined) mappedUpdates.max_friends_per_day = updates.maxFriendsPerDay;
    if (updates.totalBudgetUsd !== undefined) mappedUpdates.total_budget_usd = updates.totalBudgetUsd;
    
    return adminUpdateTaskReferralConfigImpl(context.userId, taskType, mappedUpdates);
  }));

export const adminListTaskReferralConfigs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("adminListTaskReferralConfigs", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListTaskReferralConfigsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListTaskReferralConfigsImpl(context.userId);
  }));

export const adminListTaskReferralSignups = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      taskType: z.string().optional(),
      status: z.string().optional(),
      search: z.string().optional(),
      limit: z.number().int().positive().max(500).optional(),
    }).parse(input),
  )
  .handler(withServerTiming("adminListTaskReferralSignups", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListTaskReferralSignupsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListTaskReferralSignupsImpl(context.userId, data);
  }));

export const adminGetTaskReferralAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      taskType: z.string().optional(),
      action: z.string().optional(),
      limit: z.number().int().positive().optional(),
    }).parse(input ?? {}),
  )
  .handler(withServerTiming("adminGetTaskReferralAudit", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminGetTaskReferralAuditImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminGetTaskReferralAuditImpl(context.userId, data);
  }));

export const adminOverrideTaskReferral = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      signupId: z.string().uuid(),
      action: z.enum(["approve", "reject", "reverse"]),
      reason: z.string().trim().min(2).max(500),
    }).parse(input),
  )
  .handler(withServerTiming("adminOverrideTaskReferral", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminOverrideTaskReferralImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminOverrideTaskReferralImpl(context.userId, data.signupId, data.action, data.reason);
  }));

export const adminListSpecialTasks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("adminListSpecialTasks", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListSpecialTasksImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListSpecialTasksImpl(context.userId);
  }));

export const adminUpdateSpecialTaskCounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      taskId: z.string().uuid(),
      countsForReferral: z.boolean(),
    }).parse(input),
  )
  .handler(withServerTiming("adminUpdateSpecialTaskCounts", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminUpdateSpecialTaskCountsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminUpdateSpecialTaskCountsImpl(context.userId, data.taskId, data.countsForReferral);
  }));

export const adminListOfferTasks = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(withServerTiming("adminListOfferTasks", async ({ context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminListOfferTasksImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminListOfferTasksImpl(context.userId);
  }));

export const adminUpdateOfferTaskCounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      offerTaskId: z.string().uuid(),
      countsForReferral: z.boolean().nullable(),
    }).parse(input),
  )
  .handler(withServerTiming("adminUpdateOfferTaskCounts", async ({ data, context }) => {
    const { requireRole } = await import("./admin-audit.server");
    const { adminUpdateOfferTaskCountsImpl } = await import("./coinquest.server");
    await requireRole(context.userId, ["admin"]);
    return adminUpdateOfferTaskCountsImpl(context.userId, data.offerTaskId, data.countsForReferral);
  }));
