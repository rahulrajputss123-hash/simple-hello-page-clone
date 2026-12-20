/**
 * Browser-side read of the user's own claim status for one offer (detail screen).
 * Reads offer_claims with the browser Supabase client; RLS ("own offer claims select") limits
 * rows to the signed-in user. user_id is filtered explicitly too, because admins can read all rows.
 * Same priority as the server (enrichOffersWithClaimStatus): approved > pending > started > rejected,
 * newest first within the same status.
 */
import { supabase } from "@/integrations/supabase/client";

export type ClaimStatus = "started" | "pending" | "approved" | "rejected";
export type OfferClaimState = { claim_status: ClaimStatus | null; claim_reject_reason: string | null };

const PRIORITY: Record<string, number> = { approved: 4, pending: 3, started: 2, rejected: 1 };

/** Pick the best claim from rows ordered newest first. */
export function pickBestClaim(
  rows: ReadonlyArray<{ status: string; reject_reason: string | null }>,
): OfferClaimState {
  let best: { status: string; reject_reason: string | null } | null = null;
  for (const row of rows) {
    const current = PRIORITY[row.status] ?? 0;
    const existing = best ? (PRIORITY[best.status] ?? 0) : -1;
    if (current > existing) best = row;
  }
  return {
    claim_status: (best?.status ?? null) as ClaimStatus | null,
    claim_reject_reason: best?.reject_reason ?? null,
  };
}

export async function fetchOwnOfferClaimState(userId: string, offerId: string): Promise<OfferClaimState> {
  const { data, error } = await supabase
    .from("offer_claims")
    .select("status, reject_reason, created_at")
    .eq("user_id", userId)
    .eq("offer_id", offerId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  // Generated types predate offer_claims.reject_reason (the column exists), hence the cast.
  return pickBestClaim((data ?? []) as unknown as Array<{ status: string; reject_reason: string | null }>);
}
