import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { type CampaignRow, type UntypedClient, MktRpcError, mktDb, mktRpc, num } from "./db.server";
import type { CampaignSubmissionRow, SubmissionStatus } from "./publisher.server";

/**
 * Phase 3 & 4 — admin-side: campaign approvals, proof reviews.
 *
 * CRITICAL SCHEMA CORRECTIONS:
 * - Function: mkt_decide_submission (NOT mkt_approve_proof/mkt_reject_proof!)
 * - Function: mkt_resolve_appeal (for appeals)
 * - Function: mkt_review_campaign (for campaign approval)
 * - Column: user_id (NOT publisher_id!)
 * - Column: proof_paths array (NOT proof_url string!)
 * - Column: user_note (NOT notes!)
 * - Column: appeal_text (NOT appeal_notes!)
 */

export const mktDbAdmin = mktDb as UntypedClient;

/* ------------------------------------------------------------------ types */

export type AdminCampaignView = {
  id: string;
  title: string;
  summary: string;
  advertiserName: string;
  advertiserId: string;
  verification: "auto" | "proof";
  reward: number;
  budget: number;
  maxCompletions: number;
  countries: string[];
  status: CampaignRow["status"];
  submittedAt: string;
  createdAt: string;
  // Auto-approval info
  reviewSource?: string | null;
  autoApproveAt?: string | null;
  autoApproveEligible?: boolean;
  autoApproveReason?: string | null;
};

export type AdminProofView = {
  id: string;
  campaignId: string;
  campaignTitle: string;
  publisherId: string;
  publisherName: string;
  proofPaths: string[]; // Raw storage paths
  proofUrls: Array<{ url: string | null; path: string }>; // Signed URLs (null if file missing)
  userNote: string | null;
  fieldValues: Record<string, string>; // Custom field values for text-only proofs
  status: SubmissionStatus;
  rejectionReason: string | null;
  appealText: string | null;
  reward: number;
  submittedAt: string;
};

/* ------------------------------------------------------------------ reads */

/**
 * Lists campaigns pending admin approval.
 * Includes auto-approval eligibility and countdown information.
 */
export async function listPendingCampaignsImpl(): Promise<AdminCampaignView[]> {
  const { data, error } = await mktDbAdmin
    .from("campaigns")
    .select("*, advertiser_accounts(display_name, user_id)")
    .eq("status", "pending_review")
    .order("created_at", { ascending: false });

  if (error) throw new Error(`campaigns: ${error.message}`);

  // Get marketplace settings for auto-approval calculation
  const { data: settings } = await mktDbAdmin
    .from("marketplace_settings")
    .select("auto_approve_enabled, auto_approve_after_minutes, auto_approve_skip_first_campaign")
    .eq("id", true)
    .single();

  const autoApproveEnabled = settings?.auto_approve_enabled ?? false;
  const autoApproveMinutes = settings?.auto_approve_after_minutes ?? 10;
  const skipFirstCampaign = settings?.auto_approve_skip_first_campaign ?? true;

  const campaigns = (data ?? []) as Array<
    CampaignRow & { advertiser_accounts: { display_name: string; user_id: string } | null }
  >;

  // For each campaign, check auto-approval eligibility
  return await Promise.all(
    campaigns.map(async (c) => {
      let autoApproveAt: string | null = null;
      let autoApproveEligible = false;
      let autoApproveReason: string | null = null;

      if (autoApproveEnabled && c.submitted_at) {
        const submittedDate = new Date(c.submitted_at);
        const approvalDate = new Date(submittedDate.getTime() + autoApproveMinutes * 60 * 1000);
        autoApproveAt = approvalDate.toISOString();

        // Check if this is the advertiser's first campaign (if skip_first is enabled)
        if (skipFirstCampaign) {
          const { data: firstCheck } = await mktDbAdmin
            .from("campaigns")
            .select("id")
            .eq("advertiser_id", c.advertiser_id)
            .neq("id", c.id)
            .not("status", "in", "(draft,rejected)")
            .limit(1)
            .single();

          if (!firstCheck) {
            autoApproveReason = "First campaign (manual review required)";
            autoApproveEligible = false;
          }
        }

        // Check if advertiser is flagged
        if (!autoApproveReason) {
          const { data: advertiser } = await mktDbAdmin
            .from("advertiser_accounts")
            .select("flagged_for_review")
            .eq("user_id", c.advertiser_id)
            .single();

          if (advertiser?.flagged_for_review) {
            autoApproveReason = "Advertiser flagged for review";
            autoApproveEligible = false;
          }
        }

        // Check if budget is allocated
        if (!autoApproveReason && num(c.budget_allocated) === 0) {
          autoApproveReason = "No budget allocated";
          autoApproveEligible = false;
        }

        // If no blocking reason found, eligible for auto-approval
        if (!autoApproveReason) {
          autoApproveEligible = true;
        }
      }

      return {
        id: c.id,
        title: c.name,
        summary: c.summary,
        advertiserName: c.advertiser_accounts?.display_name ?? "Unknown",
        advertiserId: c.advertiser_accounts?.user_id ?? c.advertiser_id,
        verification: c.verification_mode === "auto" ? "auto" : "proof",
        reward: num(c.publisher_reward),
        budget: num(c.budget_allocated),
        maxCompletions: c.max_completions,
        countries: c.countries ?? [],
        status: c.status,
        submittedAt: c.submitted_at ?? c.created_at,
        createdAt: c.created_at,
        reviewSource: c.review_source,
        autoApproveAt,
        autoApproveEligible,
        autoApproveReason,
      };
    }),
  );
}

/**
 * Lists proof submissions pending admin review (status = pending or appealed).
 */
export async function listPendingProofsImpl(): Promise<AdminProofView[]> {
  try {
    // Fetch submissions first
    const { data, error } = await mktDbAdmin
      .from("campaign_submissions")
      .select("*, campaigns(name)")
      .in("status", ["pending", "appealed"])
      .order("created_at", { ascending: false });

    if (error) throw new Error(`campaign_submissions: ${error.message}`);

    if (!data || data.length === 0) return [];

    // Fetch profiles for user_ids
    const userIds = [...new Set(data.map((s) => s.user_id))];
    const { data: profiles, error: profileError } = await mktDbAdmin
      .from("profiles")
      .select("id, name")
      .in("id", userIds);

    if (profileError) throw new Error(`profiles: ${profileError.message}`);

    const profileMap = new Map((profiles ?? []).map((p) => [p.id, p]));

    // Collect all proof paths for batch signed URL generation
    // Deduplicate paths across all submissions
    const allPathsSet = new Set<string>();
    
    for (const submission of data) {
      // Treat null/undefined/empty object as empty array
      const paths = Array.isArray(submission.proof_paths) ? submission.proof_paths : [];
      for (const path of paths) {
        if (path && typeof path === 'string') {
          allPathsSet.add(path);
        }
      }
    }

    const allPaths = Array.from(allPathsSet);

    // Build a map of path -> signed URL (null if file missing or error)
    const pathToUrlMap = new Map<string, string | null>();

    // Only call createSignedUrls if we have paths (never with empty array)
    if (allPaths.length > 0) {
      try {
        console.log(`[Admin Proofs] Generating signed URLs for ${allPaths.length} paths`);
        console.log(`[Admin Proofs] First 3 paths:`, allPaths.slice(0, 3));
        console.log(`[Admin Proofs] SUPABASE_URL: ${process.env.SUPABASE_URL ? 'SET' : 'MISSING'}`);
        console.log(`[Admin Proofs] SERVICE_ROLE_KEY: ${process.env.SUPABASE_SERVICE_ROLE_KEY ? 'SET (length=' + process.env.SUPABASE_SERVICE_ROLE_KEY.length + ')' : 'MISSING'}`);
        
        const { data: signedUrls, error: signError } = await supabaseAdmin.storage
          .from("offer-proofs")
          .createSignedUrls(allPaths, 3600);

        if (signError) {
          console.error("❌ [Admin Proofs] Failed to create signed URLs");
          console.error("Error object:", JSON.stringify(signError, null, 2));
          console.error("Error message:", signError.message);
          console.error("Error name:", signError.name);
          
          // Surface this error to UI instead of silently failing
          throw new Error(`Failed to generate proof URLs: ${signError.message}`);
        } else if (signedUrls) {
          // Map results back by path
          // One bad/missing file should give { url: null } for that path only
          let successCount = 0;
          let errorCount = 0;
          
          for (let i = 0; i < allPaths.length; i++) {
            const path = allPaths[i];
            const urlData = signedUrls[i];
            
            // If there's an error for this specific file, set url to null
            if (urlData?.error) {
              console.log(`⚠️  [Admin Proofs] File error for ${path}:`, urlData.error);
              pathToUrlMap.set(path, null);
              errorCount++;
            } else if (urlData?.signedUrl) {
              pathToUrlMap.set(path, urlData.signedUrl);
              successCount++;
            } else {
              console.log(`⚠️  [Admin Proofs] No URL returned for ${path}`);
              pathToUrlMap.set(path, null);
              errorCount++;
            }
          }
          
          console.log(`✅ [Admin Proofs] Signed URLs: ${successCount} success, ${errorCount} errors out of ${allPaths.length} total`);
          
          if (successCount === 0 && errorCount > 0) {
            console.error("❌ [Admin Proofs] ALL files failed to sign - check bucket permissions");
          }
        } else {
          console.error("❌ [Admin Proofs] createSignedUrls returned null data");
          throw new Error("Storage API returned no data for signed URLs");
        }
      } catch (signError) {
        // Catch any unexpected errors during signing
        console.error("❌ [Admin Proofs] Unexpected error creating signed URLs");
        console.error("Error:", signError);
        console.error("Stack:", signError instanceof Error ? signError.stack : "No stack");
        
        // Don't silently swallow - re-throw so UI shows error
        throw new Error(
          `Failed to load proof images: ${signError instanceof Error ? signError.message : String(signError)}`
        );
      }
    }

    return (
      (data ?? []) as Array<CampaignSubmissionRow & { campaigns: { name: string } | null }>
    ).map((s) => {
      // Treat proof_paths null/undefined/{} as []
      const proofPaths = Array.isArray(s.proof_paths) ? s.proof_paths : [];
      
      return {
        id: s.id,
        campaignId: s.campaign_id,
        campaignTitle: s.campaigns?.name ?? "Campaign",
        publisherId: s.user_id, // NOT publisher_id!
        publisherName: profileMap.get(s.user_id)?.name ?? "User",
        proofPaths, // Normalized array
        proofUrls: proofPaths.map((path) => ({
          path,
          url: pathToUrlMap.get(path) ?? null,
        })),
        userNote: s.user_note,
        fieldValues: s.field_values || {},
        status: s.status,
        rejectionReason: s.rejection_reason,
        appealText: s.appeal_text,
        reward: num(s.reward_amount),
        submittedAt: s.created_at,
      };
    });
  } catch (error) {
    // Log the full error for debugging
    console.error("listPendingProofsImpl error:", error);
    console.error("Stack trace:", error instanceof Error ? error.stack : "No stack trace");
    
    // Re-throw with the actual error message so it shows in server logs and UI
    throw new Error(
      `Failed to load proof submissions: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/* ----------------------------------------------------------------- actions */

export class AdminActionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AdminActionError";
    this.code = code;
  }
}

/**
 * Admin reviews (approves/rejects) a campaign submission for launch.
 * Uses mkt_review_campaign function.
 */
export async function reviewCampaignImpl(
  adminId: string,
  campaignId: string,
  decision: "approved" | "rejected",
  note: string,
): Promise<void> {
  // Get campaign data for notifications
  const { data: campaign } = await mktDb
    .from("campaigns")
    .select("advertiser_id, name")
    .eq("id", campaignId)
    .maybeSingle();

  try {
    await mktRpc("mkt_review_campaign", {
      p_campaign_id: campaignId,
      p_admin: adminId,
      p_decision: decision,
      p_note: note,
    });
    // Notification sent by database trigger mkt_notify_campaign_reviewed
  } catch (err) {
    if (err instanceof MktRpcError) {
      throw new AdminActionError(err.code, humanAdminError(err.code));
    }
    throw err;
  }
}

/**
 * Admin or advertiser decides on a proof submission (approve/reject).
 * CRITICAL: Uses mkt_decide_submission - SINGLE function for both approve AND reject!
 * This is NOT mkt_approve_proof/mkt_reject_proof (those don't exist!)
 */
export async function reviewProofImpl(
  actorId: string,
  submissionId: string,
  role: "admin" | "advertiser",
  decision: "approved" | "rejected",
  reason: string | null,
): Promise<void> {
  // Validate reason required for rejection
  if (decision === "rejected" && !reason) {
    throw new AdminActionError(
      "REASON_REQUIRED",
      "Reason is required when rejecting a submission.",
    );
  }

  // Get submission data for notifications
  const { data: submission } = await mktDb
    .from("campaign_submissions")
    .select("publisher_id, publisher_reward, campaigns!inner(name)")
    .eq("id", submissionId)
    .maybeSingle();

  try {
    await mktRpc("mkt_decide_submission", {
      // SINGLE function!
      p_submission_id: submissionId,
      p_actor: actorId,
      p_role: role,
      p_decision: decision,
      p_reason: reason || null,
    });
    // Notification sent by database trigger mkt_notify_proof_decision
  } catch (err) {
    if (err instanceof MktRpcError) {
      throw new AdminActionError(err.code, humanAdminError(err.code));
    }
    throw err;
  }
}

/**
 * Admin resolves an appealed submission (final decision).
 * Uses mkt_resolve_appeal function.
 */
export async function resolveAppealImpl(
  adminId: string,
  submissionId: string,
  decision: "approved" | "rejected",
  note: string,
): Promise<void> {
  if (!note || note.trim().length < 10) {
    throw new AdminActionError("NOTE_REQUIRED", "A detailed note (at least 10 chars) is required.");
  }

  try {
    await mktRpc("mkt_resolve_appeal", {
      p_submission_id: submissionId,
      p_admin: adminId,
      p_decision: decision,
      p_note: note,
    });
  } catch (err) {
    if (err instanceof MktRpcError) {
      throw new AdminActionError(err.code, humanAdminError(err.code));
    }
    throw err;
  }
}

function humanAdminError(code: string): string {
  switch (code) {
    case "MKT_CAMPAIGN_NOT_FOUND":
      return "Campaign not found.";
    case "MKT_INVALID_STATUS":
      return "Campaign or submission is not in a reviewable state.";
    case "MKT_INSUFFICIENT_FUNDS":
      return "Campaign budget exhausted.";
    case "MKT_SUBMISSION_NOT_FOUND":
      return "Submission not found.";
    case "MKT_REASON_REQUIRED":
      return "A reason is required for this action.";
    default:
      return "Something went wrong.";
  }
}
