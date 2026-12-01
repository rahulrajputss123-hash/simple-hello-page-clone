import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import crypto from "crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { type CampaignRow, type UntypedClient, MktRpcError, mktDb, mktRpc, num } from "./db.server";

/**
 * Phase 4 — publisher-side: active campaigns list, click recording, proof submission, appeal flow.
 *
 * CRITICAL SCHEMA CORRECTIONS:
 * - Column: user_id (NOT publisher_id!)
 * - Column: proof_paths text[] array (NOT proof_url string!)
 * - Column: user_note (NOT notes!)
 * - Column: appeal_text (NOT appeal_notes!)
 * - Function: mkt_start (NOT recordClick!)
 * - Function: mkt_appeal (NOT mkt_appeal_submission!)
 * - IP addresses must be hashed before storing (ip_hash not ip_address)
 */

export const mktDbPublisher = supabaseAdmin as unknown as UntypedClient;

/* ------------------------------------------------------------------ types */

function normalizeCampaignCountries(countries: string[] | null | undefined): string[] {
  const values = countries ?? [];
  return values.some((value) => ["*", "ALL", "WW"].includes(value.toUpperCase())) ? [] : values;
}

function deviceFromUserAgent(userAgent: string | null): string {
  const ua = (userAgent ?? "").toLowerCase();
  if (ua.includes("android")) return "android";
  if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ios")) return "ios";
  return "desktop";
}

export type PublisherCampaignView = {
  id: string;
  title: string;
  description: string;
  reward: number;
  verification: "auto" | "proof";
  maxCompletions: number;
  completionsCount: number;
  slotsRemaining: number | null;
  slotsLeft: number | null;
  countries: string[];
  category: string | null;
  subcategory: string | null;
  estimatedMinutes: number | null;
  featured: boolean;
  createdAt: string;
  proofMode: string | null;
  proofMinImages: number;
  proofMaxImages: number;
  proofFields: Array<{ key: string; label: string; required: boolean; maxLen: number }>;
  proofDescription: string | null;
  proofExampleUrl: string | null;
};

export type SubmissionStatus =
  "pending" | "approved" | "rejected" | "appealed" | "appeal_approved" | "appeal_rejected";

export type SubmissionView = {
  id: string;
  campaignId: string;
  campaignTitle: string;
  proofPaths: string[]; // Array!
  userNote: string | null;
  status: SubmissionStatus;
  rejectionReason: string | null;
  appealText: string | null;
  reward: number;
  submittedAt: string;
  reviewedAt: string | null;
};

export type CampaignSubmissionRow = {
  id: string;
  campaign_id: string;
  user_id: string; // NOT publisher_id!
  proof_paths: string[]; // Array!
  user_note: string | null;
  status: SubmissionStatus;
  rejection_reason: string | null;
  appeal_text: string | null;
  reward_amount: string | number;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  wallet_transaction_id: string | null;
  updated_at: string;
};

/* ------------------------------------------------------------------ reads */

/**
 * Lists campaigns that are active and visible to publishers (admin-approved).
 * Excludes campaigns the user already submitted proof for (one submission per campaign).
 * Featured campaigns (not expired) are included and marked with featured=true.
 */
export async function listActiveCampaignsImpl(userId: string): Promise<PublisherCampaignView[]> {
  const { data, error } = await mktDbPublisher
    .from("campaigns")
    .select(
      `
      id, name, summary, description, publisher_reward, verification_mode, max_completions, completions_count, 
      countries, category_id, subcategory_id, estimated_minutes, is_featured, featured_expires_at, created_at,
      proof_min_images, proof_max_images, proof_fields, proof_description,
      marketplace_categories:category_id (name),
      marketplace_subcategories:subcategory_id (name),
      campaign_options!left(proof_mode, proof_example_url)
    `,
    )
    .eq("status", "active")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("listActiveCampaignsImpl error:", {
      message: error.message,
      code: (error as any).code,
      details: (error as any).details,
      hint: (error as any).hint,
    });
    throw new Error(`campaigns: ${error.message}`);
  }
  const campaigns = (data ?? []) as any[];

  // Filter out campaigns user already submitted to
  const { data: existingSubmissions } = await mktDbPublisher
    .from("campaign_submissions")
    .select("campaign_id")
    .eq("user_id", userId); // NOT publisher_id!

  const submittedIds = new Set(
    (existingSubmissions ?? []).map((s: { campaign_id: string }) => s.campaign_id),
  );

  const now = new Date();
  return campaigns
    .filter((c: any) => !submittedIds.has(c.id))
    .map((c: any) => {
      const slotsLeft = c.max_completions > c.completions_count 
        ? c.max_completions - c.completions_count 
        : 0;
      
      // Get proof_mode from campaign_options (may be null if no row exists)
      const proofModeFromOptions = c.campaign_options?.[0]?.proof_mode || null;
      const proofFields = c.proof_fields ?? [];
      const minImages = c.proof_min_images ?? 1;
      
      // Derive proof_mode when missing
      let derivedMode = proofModeFromOptions;
      if (!derivedMode && c.verification_mode !== "auto") {
        const hasRequiredFields = proofFields.some((f: any) => f.required);
        if (minImages >= 1 && !hasRequiredFields) {
          derivedMode = "screenshot";
        } else if (minImages === 0 && proofFields.length > 0) {
          derivedMode = "text";
        } else {
          derivedMode = "both";
        }
      }
      
      return {
        id: c.id,
        title: c.name,
        description: c.description || c.summary, // Use full description, not summary
        reward: num(c.publisher_reward),
        verification: c.verification_mode === "auto" ? "auto" : "proof",
        maxCompletions: c.max_completions,
        completionsCount: c.completions_count,
        slotsRemaining: slotsLeft > 0 ? slotsLeft : null,
        slotsLeft: slotsLeft > 0 ? slotsLeft : null,
        countries: normalizeCampaignCountries(c.countries),
        category: c.marketplace_categories?.name || null,
        subcategory: c.marketplace_subcategories?.name || null,
        estimatedMinutes: c.estimated_minutes,
        // Check featured status: must be featured AND not expired
        featured:
          c.is_featured && c.featured_expires_at ? new Date(c.featured_expires_at) > now : false,
        createdAt: c.created_at,
        proofMode: derivedMode,
        proofMinImages: c.proof_min_images ?? 1,
        proofMaxImages: c.proof_max_images ?? 3,
        proofFields: proofFields,
        proofDescription: c.proof_description || null,
        proofExampleUrl: c.campaign_options?.[0]?.proof_example_url || null,
      };
    });
}

/**
 * Lists all submissions by this publisher, with campaign titles.
 */
export async function listMySubmissionsImpl(userId: string): Promise<SubmissionView[]> {
  const { data, error } = await mktDbPublisher
    .from("campaign_submissions")
    .select("*, campaigns(name)")
    .eq("user_id", userId) // NOT publisher_id!
    .order("created_at", { ascending: false });

  if (error) throw new Error(`campaign_submissions: ${error.message}`);

  return (
    (data ?? []) as Array<CampaignSubmissionRow & { campaigns: { name: string } | null }>
  ).map((s) => ({
    id: s.id,
    campaignId: s.campaign_id,
    campaignTitle: s.campaigns?.name ?? "Campaign",
    proofPaths: s.proof_paths, // Array!
    userNote: s.user_note,
    status: s.status,
    rejectionReason: s.rejection_reason,
    appealText: s.appeal_text,
    reward: num(s.reward_amount),
    submittedAt: s.created_at,
    reviewedAt: s.reviewed_at,
  }));
}

export async function getCampaignForEarnerImpl(userId: string, campaignId: string) {
  const { data: campaign, error } = await mktDbPublisher
    .from("campaigns")
    .select(
      "id,name,summary,description,publisher_reward,verification_mode,proof_description,proof_min_images,proof_max_images,proof_fields,max_completions,completions_count,countries,campaign_options!left(proof_mode,proof_example_url)",
    )
    .eq("id", campaignId)
    .eq("status", "active")
    .maybeSingle();
  
  if (error) {
    console.error("getCampaignForEarnerImpl error:", {
      message: error.message,
      code: (error as any).code,
      details: (error as any).details,
      hint: (error as any).hint,
      campaignId,
    });
    throw new Error(error.message);
  }
  if (!campaign) return null;
  
  const { data: click, error: clickError } = await mktDbPublisher
    .from("campaign_clicks")
    .select("click_id,status")
    .eq("campaign_id", campaignId)
    .eq("user_id", userId)
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  
  if (clickError) {
    console.error("getCampaignForEarnerImpl click error:", {
      message: clickError.message,
      code: (clickError as any).code,
      details: (clickError as any).details,
      campaignId,
      userId,
    });
    throw new Error(clickError.message);
  }
  
  // Extract proof_mode from campaign_options and flatten it
  const campaignOptions = campaign.campaign_options as any;
  const proofModeFromOptions = Array.isArray(campaignOptions) 
    ? campaignOptions[0]?.proof_mode 
    : campaignOptions?.proof_mode;
  const proofExampleUrlFromOptions = Array.isArray(campaignOptions)
    ? campaignOptions[0]?.proof_example_url
    : campaignOptions?.proof_example_url;
  
  const proofFields = campaign.proof_fields ?? [];
  const minImages = campaign.proof_min_images ?? 1;
  
  // Derive proof_mode when missing (same logic as listActiveCampaignsImpl)
  let derivedMode = proofModeFromOptions || null;
  if (!derivedMode && campaign.verification_mode !== "auto") {
    const hasRequiredFields = proofFields.some((f: any) => f.required);
    if (minImages >= 1 && !hasRequiredFields) {
      derivedMode = "screenshot";
    } else if (minImages === 0 && proofFields.length > 0) {
      derivedMode = "text";
    } else {
      derivedMode = "both";
    }
  }
  
  return {
    ...campaign,
    countries: normalizeCampaignCountries(campaign.countries),
    clickId: click?.click_id ?? null,
    proofMode: derivedMode,
    proofExampleUrl: proofExampleUrlFromOptions || null,
  };
}

/* --------------------------------------------------------------- click recording */

export class SubmissionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SubmissionError";
    this.code = code;
  }
}

/**
 * Records a campaign click (mkt_start).
 * For proof-based campaigns, this reserves budget and creates a click record.
 * Returns the click_id which is needed for proof submission.
 */
export async function startCampaignImpl(
  userId: string,
  campaignId: string,
  userAgent: string | null = null,
): Promise<{ clickId: string; expiresAt: string; redirectUrl?: string }> {
  const request = getRequest();
  const forwarded = request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const clientIp = forwarded || request?.headers.get("x-real-ip") || "unknown";
  const country = (
    request?.headers.get("x-vercel-ip-country") ||
    request?.headers.get("cf-ipcountry") ||
    ""
  )
    .trim()
    .toUpperCase();
  const ipHash = crypto.createHash("sha256").update(clientIp).digest("hex");

  try {
    const result = await mktRpc<{ click_id: string; expires_at: string }>("mkt_start", {
      p_campaign_id: campaignId,
      p_user_id: userId, // NOT publisher_id!
      p_meta: {
        ip_hash: ipHash, // NOT raw ip_address!
        user_agent: userAgent,
        country: /^[A-Z]{2}$/.test(country) ? country : null,
        device: deviceFromUserAgent(userAgent),
        timestamp: new Date().toISOString(),
      },
    });

    const { data: campaign, error: campaignError } = await mktDbPublisher
      .from("campaigns")
      .select("verification_mode, tracking_url")
      .eq("id", campaignId)
      .single();
    if (campaignError) throw new Error(`campaign: ${campaignError.message}`);

    return {
      clickId: result.click_id,
      expiresAt: result.expires_at,
      ...(campaign?.verification_mode === "auto" && campaign.tracking_url
        ? {
            redirectUrl: campaign.tracking_url
              .split("{click_id}")
              .join(encodeURIComponent(result.click_id)),
          }
        : {}),
    };
  } catch (err) {
    if (err instanceof MktRpcError) {
      throw new SubmissionError(err.code, humanSubmissionError(err.code));
    }
    throw err;
  }
}

/* --------------------------------------------------------------- submission */

/* ------------------------------------------------------------------ types for upload URLs */

export type ProofUploadUrl = {
  path: string;
  uploadUrl: string;
  token: string;
};

export type ProofUploadUrlsResponse = {
  uploadUrls: ProofUploadUrl[];
};

/**
 * Request signed upload URLs for campaign proof images.
 * Returns scoped URLs: {userId}/campaign/{campaignId}/{uuid}.webp
 */
export async function requestCampaignProofUploadUrlsImpl(
  userId: string,
  campaignId: string,
  fileCount: number,
): Promise<ProofUploadUrlsResponse> {
  if (fileCount < 0 || fileCount > 5) {
    throw new Error("File count must be between 0 and 5");
  }
  
  // Allow zero files for text-only proof
  if (fileCount === 0) {
    return { uploadUrls: [] };
  }

  const urls: ProofUploadUrl[] = [];
  
  for (let i = 0; i < fileCount; i++) {
    const uuid = crypto.randomUUID();
    const path = `${userId}/campaign/${campaignId}/${uuid}.webp`;
    
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const storage = (supabaseAdmin as any).storage;
    const { data, error } = await storage.from("offer-proofs").createSignedUploadUrl(path);
    
    if (error || !data) {
      throw new Error(error?.message ?? "Could not create upload URL.");
    }
    
    urls.push({
      path,
      uploadUrl: data.signedUrl ?? data.signed_url ?? "",
      token: data.token ?? "",
    });
  }
  
  return { uploadUrls: urls };
}

export const submitProofInput = z.object({
  clickId: z.string().uuid(),
  proofPaths: z.array(z.string().min(1)).min(0).max(5), // Private storage object paths (0+ for text-only proof)
  fieldValues: z.record(z.string()).optional(), // Custom field values keyed by field.key
  userNote: z.string().max(500).optional(),
});
export type SubmitProofInput = z.infer<typeof submitProofInput>;

/**
 * Combined submission input: submits proof with pre-uploaded file paths.
 * Files are uploaded client-side to signed URLs, then paths are submitted here.
 */
export const submitProofForCampaignInput = z.object({
  campaignId: z.string().uuid(),
  proofPaths: z.array(z.string().min(1)).min(0).max(5), // Pre-uploaded storage paths (0+ for text-only)
  fieldValues: z.record(z.string()).optional(),
  userNote: z.string().max(500).optional(),
});
export type SubmitProofForCampaignInput = z.infer<typeof submitProofForCampaignInput>;

/**
 * Creates a proof submission. Status starts as "pending". The mkt_submit_proof function
 * validates the click exists, hasn't expired, and no duplicate submission.
 */
export async function submitProofImpl(
  userId: string,
  input: SubmitProofInput,
): Promise<{ submissionId: string }> {
  try {
    const result = await mktRpc<{ submission_id: string }>("mkt_submit_proof", {
      p_click_id: input.clickId,
      p_user_id: userId, // NOT publisher_id!
      p_paths: input.proofPaths, // Array!
      p_fields: input.fieldValues || {},
      p_note: input.userNote || null,
    });
    // Notification sent by database trigger mkt_notify_new_submission

    return { submissionId: result.submission_id };
  } catch (err) {
    if (err instanceof MktRpcError) {
      // For MKT_INVALID_PROOF, extract the DETAIL message from the error
      if (err.code === "MKT_INVALID_PROOF") {
        // Error message format: "mkt_submit_proof: MKT_INVALID_PROOF\nDETAIL: <friendly message>"
        const detailMatch = err.message.match(/DETAIL:\s*(.+)/i);
        const friendlyMessage = detailMatch?.[1] || humanSubmissionError(err.code);
        throw new SubmissionError(err.code, friendlyMessage);
      }
      throw new SubmissionError(err.code, humanSubmissionError(err.code));
    }
    throw err;
  }
}

/**
 * Unified proof submission: validates paths, starts click if needed, then submits proof.
 * Files must be pre-uploaded to signed URLs; this function validates path ownership.
 */
export async function submitProofForCampaignImpl(
  userId: string,
  input: SubmitProofForCampaignInput,
): Promise<{ submissionId: string }> {
  // 0. Validate path ownership: all paths must start with {userId}/campaign/{campaignId}/
  const expectedPrefix = `${userId}/campaign/${input.campaignId}/`;
  for (const path of input.proofPaths) {
    if (!path.startsWith(expectedPrefix)) {
      throw new SubmissionError(
        "MKT_INVALID_PROOF",
        "Invalid proof path. Files must be uploaded through the proper upload flow."
      );
    }
  }

  // 1. Run independent queries in parallel
  const [campaignResult, clickResult] = await Promise.all([
    // Fetch campaign to validate proof_mode
    mktDbPublisher
      .from("campaigns")
      .select("proof_mode, proof_min_images, proof_fields")
      .eq("id", input.campaignId)
      .single(),
    // Find existing active click
    mktDbPublisher
      .from("campaign_clicks")
      .select("click_id")
      .eq("campaign_id", input.campaignId)
      .eq("user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const { data: campaign, error: campaignError } = campaignResult;
  if (campaignError || !campaign) {
    throw new SubmissionError("MKT_NOT_AVAILABLE", "Campaign not found.");
  }

  // 2. Verify uploaded files exist in storage
  if (input.proofPaths.length > 0) {
    const { data: fileList, error: listError } = await supabaseAdmin.storage
      .from("offer-proofs")
      .list(expectedPrefix.replace(/\/$/, ""), {
        limit: 100,
        sortBy: { column: "created_at", order: "desc" },
      });

    if (listError) {
      throw new Error(`Failed to verify uploaded files: ${listError.message}`);
    }

    const existingFiles = new Set(fileList?.map(f => `${expectedPrefix}${f.name}`) || []);
    
    for (const path of input.proofPaths) {
      if (!existingFiles.has(path)) {
        throw new SubmissionError(
          "MKT_INVALID_PROOF",
          `Proof file not found: ${path.split('/').pop()}. Please upload files before submitting.`
        );
      }
    }
  }

  // 3. Validate proof submission based on proof_mode
  const hasImages = input.proofPaths.length > 0;
  const proofFields = (campaign.proof_fields || []) as Array<{ key: string; required: boolean }>;
  const hasFieldValues = proofFields.some(field => {
    const value = input.fieldValues?.[field.key];
    return value && value.trim().length > 0;
  });

  const proofMode = campaign.proof_mode;
  const minImages = campaign.proof_min_images ?? 0;

  if (proofMode === "either") {
    if (!hasImages && !hasFieldValues) {
      throw new SubmissionError(
        "MKT_INVALID_PROOF",
        "Please provide either a screenshot or fill in the required details."
      );
    }
  } else if (proofMode === "both") {
    if (input.proofPaths.length < minImages) {
      throw new SubmissionError(
        "MKT_INVALID_PROOF",
        `Please upload at least ${minImages} image${minImages === 1 ? "" : "s"}.`
      );
    }
    for (const field of proofFields) {
      if (field.required) {
        const value = input.fieldValues?.[field.key];
        if (!value || !value.trim()) {
          throw new SubmissionError(
            "MKT_INVALID_PROOF",
            `Please fill in all required fields.`
          );
        }
      }
    }
  } else if (proofMode === "screenshot") {
    if (input.proofPaths.length < minImages) {
      throw new SubmissionError(
        "MKT_INVALID_PROOF",
        `Please upload at least ${minImages} screenshot${minImages === 1 ? "" : "s"}.`
      );
    }
  } else if (proofMode === "text") {
    for (const field of proofFields) {
      if (field.required) {
        const value = input.fieldValues?.[field.key];
        if (!value || !value.trim()) {
          throw new SubmissionError(
            "MKT_INVALID_PROOF",
            `Please fill in all required fields.`
          );
        }
      }
    }
  } else if (proofMode === null) {
    // Fallback to legacy heuristic validation
    const hasRequiredFields = proofFields.some(f => f.required);
    if (minImages >= 1 && !hasRequiredFields) {
      if (input.proofPaths.length < minImages) {
        throw new SubmissionError(
          "MKT_INVALID_PROOF",
          `Please upload at least ${minImages} screenshot${minImages === 1 ? "" : "s"}.`
        );
      }
    } else if (minImages === 0 && proofFields.length > 0) {
      for (const field of proofFields) {
        if (field.required) {
          const value = input.fieldValues?.[field.key];
          if (!value || !value.trim()) {
            throw new SubmissionError(
              "MKT_INVALID_PROOF",
              `Please fill in all required fields.`
            );
          }
        }
      }
    } else {
      if (input.proofPaths.length < minImages) {
        throw new SubmissionError(
          "MKT_INVALID_PROOF",
          `Please upload at least ${minImages} image${minImages === 1 ? "" : "s"}.`
        );
      }
      for (const field of proofFields) {
        if (field.required) {
          const value = input.fieldValues?.[field.key];
          if (!value || !value.trim()) {
            throw new SubmissionError(
              "MKT_INVALID_PROOF",
              `Please fill in all required fields.`
            );
          }
        }
      }
    }
  }

  // 4. Get or create click
  let clickId: string;
  const { data: existingClick } = clickResult;
  
  if (existingClick) {
    clickId = existingClick.click_id;
  } else {
    const request = getRequest();
    const userAgent =
      typeof navigator !== "undefined" ? navigator.userAgent : request?.headers.get("user-agent");
    const startResult = await startCampaignImpl(userId, input.campaignId, userAgent || null);
    clickId = startResult.clickId;
  }

  // 5. Submit proof with validated paths
  return submitProofImpl(userId, {
    clickId,
    proofPaths: input.proofPaths,
    fieldValues: input.fieldValues,
    userNote: input.userNote,
  });
}

/* ----------------------------------------------------------------- appeal */

export const appealSubmissionInput = z.object({
  submissionId: z.string().uuid(),
  appealText: z.string().min(20).max(1000), // At least 20 chars required
});
export type AppealSubmissionInput = z.infer<typeof appealSubmissionInput>;

/**
 * Publisher appeals a rejected submission.
 * Function is mkt_appeal (NOT mkt_appeal_submission!)
 */
export async function appealSubmissionImpl(
  userId: string,
  input: AppealSubmissionInput,
): Promise<void> {
  try {
    await mktRpc("mkt_appeal", {
      // NOT mkt_appeal_submission!
      p_submission_id: input.submissionId,
      p_user_id: userId, // NOT publisher_id!
      p_text: input.appealText, // NOT appeal_notes!
    });
  } catch (err) {
    if (err instanceof MktRpcError) {
      throw new SubmissionError(err.code, humanSubmissionError(err.code));
    }
    throw err;
  }
}

function humanSubmissionError(code: string): string {
  switch (code) {
    case "MKT_NOT_AVAILABLE":
      return "This campaign is no longer accepting submissions.";
    case "MKT_ALREADY_STARTED":
      return "You already started this campaign.";
    case "MKT_CAMPAIGN_FULL":
    case "MKT_NO_SLOTS":
      return "This campaign reached its completion limit.";
    case "MKT_DAILY_LIMIT":
      return "Today's slots for this task are full. Try again later.";
    case "MKT_SUBMISSION_NOT_FOUND":
      return "Submission not found.";
    case "MKT_CLICK_NOT_FOUND":
      return "Click not found or expired.";
    case "MKT_CLICK_EXPIRED":
      return "Your click window expired. Please start again.";
    case "MKT_DUPLICATE_SUBMISSION":
    case "MKT_ALREADY_DONE":
      return "You already submitted proof for this click.";
    case "MKT_NOT_APPEALLABLE":
    case "MKT_APPEAL_DEADLINE_PASSED":
      return "This submission can no longer be appealed.";
    case "MKT_INVALID_PROOF":
      return "Please provide the required proof (screenshot or details).";
    case "MKT_NOT_ELIGIBLE":
      return "You are not eligible for this campaign.";
    default:
      return "Something went wrong. Please try again.";
  }
}
