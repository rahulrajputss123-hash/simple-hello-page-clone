import { describe, it, expect, vi, beforeEach } from "vitest";

const state: { claim: { id: string; status: string } | null } = { claim: null };
const walletApply = vi.fn();
const logAutomation = vi.fn();

vi.mock("@/integrations/supabase/client.server", () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: state.claim, error: null }),
  };
  return { supabaseAdmin: { from: () => chain } };
});
vi.mock("@/lib/automation/logs.server", () => ({ logAutomation: (...a: unknown[]) => logAutomation(...a) }));
vi.mock("@/lib/wallet/rpc.server", () => ({
  walletApply: (...a: unknown[]) => walletApply(...a),
  deterministicReferenceId: (...parts: string[]) => `ref:${parts.join(":")}`,
}));

import { creditAdditionalOfferEvent, isUserOfferConflict } from "../multi-event-credit.server";

const base = {
  provider: "torox" as const,
  logSource: "torox_feed_postback",
  userId: "u1",
  offerId: "o1",
  offerTitle: "Game",
  dedupKey: "100:Reach Rank 3",
  reward: 0.13,
  requiresManualReview: false,
  context: {},
};

beforeEach(() => {
  state.claim = null;
  walletApply.mockReset();
  logAutomation.mockReset();
});

describe("isUserOfferConflict", () => {
  it("matches only the user+offer unique violations", () => {
    expect(isUserOfferConflict({ code: "23505", message: 'violates unique constraint "offer_claims_user_id_offer_id_key"' })).toBe(true);
    expect(isUserOfferConflict({ code: "23505", message: 'violates unique constraint "offer_claims_user_offer_active_uniq"' })).toBe(true);
    expect(isUserOfferConflict({ code: "23505", message: 'violates unique constraint "offer_claims_provider_lead_uniq"' })).toBe(false);
    expect(isUserOfferConflict({ code: "08006", message: "connection reset" })).toBe(false);
    expect(isUserOfferConflict(null)).toBe(false);
  });
});

describe("creditAdditionalOfferEvent", () => {
  it("credits a later event once when the claim is approved", async () => {
    state.claim = { id: "c1", status: "approved" };
    walletApply.mockResolvedValue({ duplicate: false, transactionId: "t1" });
    const r = await creditAdditionalOfferEvent(base);
    expect(r).toMatchObject({ handled: true, ok: true, status: "credited", reward: 0.13, claimId: "c1" });
    expect(walletApply).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", amount: 0.13, source: "offer", kind: "earned", referenceId: "ref:torox:event:100:Reach Rank 3" }),
    );
  });

  it("a repeated postback for the same event is a duplicate (wallet idempotency)", async () => {
    state.claim = { id: "c1", status: "approved" };
    walletApply.mockResolvedValue({ duplicate: true, transactionId: "t1" });
    const r = await creditAdditionalOfferEvent(base);
    expect(r).toMatchObject({ handled: true, ok: true, status: "duplicate" });
  });

  it("does not credit when the claim is not approved", async () => {
    state.claim = { id: "c1", status: "pending" };
    const r = await creditAdditionalOfferEvent(base);
    expect(r).toMatchObject({ handled: true, ok: false, reason: "claim_pending" });
    expect(walletApply).not.toHaveBeenCalled();
  });

  it("does not auto-credit over the cap", async () => {
    state.claim = { id: "c1", status: "approved" };
    const r = await creditAdditionalOfferEvent({ ...base, requiresManualReview: true });
    expect(r).toMatchObject({ handled: true, ok: true });
    expect(walletApply).not.toHaveBeenCalled();
  });

  it("wallet failure is reported as rejected so the network retries", async () => {
    state.claim = { id: "c1", status: "approved" };
    walletApply.mockRejectedValue(new Error("WALLET_X"));
    const r = await creditAdditionalOfferEvent(base);
    expect(r).toMatchObject({ handled: true, ok: false, reason: "wallet_credit_failed" });
  });

  it("not handled when no claim exists", async () => {
    const r = await creditAdditionalOfferEvent(base);
    expect(r).toEqual({ handled: false });
  });
});
