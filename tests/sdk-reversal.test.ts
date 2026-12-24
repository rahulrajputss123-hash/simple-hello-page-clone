import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Generic SDK reversal (Phase A): adapters that set reversal:true are routed to
 * sdk_conversion_reverse (debits the ORIGINAL credit once) and never credited; strictAuth rejects
 * without writing a conversion row. The SQL itself was verified separately in a rolled-back transaction.
 */

const PROVIDER = {
  id: "prov-1", slug: "fakenet", name: "FakeNet", enabled: true, status: "live",
  postback_auth_mode: "none", user_identity_mode: "user_uuid", dedupe_strategy: "transaction_id",
  dedupe_window_hours: 720, transaction_id_param: "tx", user_id_param: "u", reward_param: "amt",
  currency_per_usd: 1, reward_multiplier: 0.8, min_reward: 0, max_reward: null, rounding_mode: "nearest",
};

const state = {
  writes: [] as Array<{ table: string; op: string }>,
  rpc: vi.fn(),
  adapter: {} as Record<string, unknown>,
  verify: true,
};

class Q {
  constructor(private table: string) {}
  select() { return this; }
  eq() { return this; }
  gte() { return this; }
  insert() { state.writes.push({ table: this.table, op: "insert" }); return this; }
  upsert() { state.writes.push({ table: this.table, op: "upsert" }); return Promise.resolve({ data: null, error: null }); }
  update() { state.writes.push({ table: this.table, op: "update" }); return this; }
  maybeSingle() {
    if (this.table === "sdk_offerwall_providers") return Promise.resolve({ data: PROVIDER, error: null });
    if (this.table === "profiles") return Promise.resolve({ data: { id: "11111111-1111-1111-1111-111111111111" }, error: null });
    return Promise.resolve({ data: null, error: null });
  }
}

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: (t: string) => new Q(t) } }));
vi.mock("@/lib/coinquest.server", () => ({ payReferralMilestone: vi.fn() }));
vi.mock("@/lib/automation/logs.server", () => ({ logAutomation: vi.fn() }));
vi.mock("@/lib/sdk-offerwall/registry.server", () => ({ getSdkAdapter: () => state.adapter }));
vi.mock("@/lib/wallet/rpc.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/wallet/rpc.server")>("@/lib/wallet/rpc.server");
  return { ...actual, reverseSdkConversionRpc: (...a: unknown[]) => state.rpc(...a), creditSdkConversionRpc: vi.fn(), walletApply: vi.fn() };
});

import { processSdkPostback } from "@/lib/automation/postback.server";

const USER = "11111111-1111-1111-1111-111111111111";
const req = (params: Record<string, string> = {}) => ({
  slug: "fakenet", params, rawBody: "", headers: {}, sourceIp: "1.2.3.4",
});
const adapter = (over: Record<string, unknown> = {}) => ({
  slug: "fakenet",
  integrationType: "web_sdk",
  verifyPostback: () => state.verify,
  parsePostback: (_p: unknown, payload: Record<string, string>) => ({
    providerTransactionId: payload["tx"] ?? "",
    providerUserRef: payload["u"] ?? USER,
    currencyAmount: Number(payload["amt"] ?? 0),
    raw: payload,
    reversal: true,
  }),
  ...over,
});

beforeEach(() => {
  state.writes = [];
  state.verify = true;
  state.rpc = vi.fn().mockResolvedValue({ reversed: true, reason: "reversed", debited: 0.4, conversionId: "c1", userId: USER });
  state.adapter = adapter();
});

describe("processSdkReversal", () => {
  it("reverses by transaction id, passes no amount, and never credits", async () => {
    const r = await processSdkPostback(req({ tx: "T1", amt: "-9.99" }));
    expect(r).toMatchObject({ ok: true, status: "reversed" });
    expect(state.rpc).toHaveBeenCalledTimes(1);
    const arg = state.rpc.mock.calls[0]![0];
    expect(arg).toMatchObject({ providerId: "prov-1", providerTransactionId: "T1" });
    expect(JSON.stringify(arg)).not.toContain("9.99"); // callback amount is never used
    expect(state.writes.filter((w) => w.table === "sdk_offerwall_conversions")).toHaveLength(0);
  });

  it("repeated reversal is acknowledged (200) without a second debit", async () => {
    state.rpc = vi.fn().mockResolvedValue({ reversed: false, reason: "already_reversed", debited: 0, conversionId: "c1", userId: null });
    const r = await processSdkPostback(req({ tx: "T1" }));
    expect(r).toMatchObject({ ok: true, status: "duplicate", reason: "already_reversed" });
  });

  it("reversal before credit is recorded (tombstone) and acknowledged", async () => {
    state.rpc = vi.fn().mockResolvedValue({ reversed: true, reason: "reversed_before_credit", debited: 0, conversionId: null, userId: null });
    const r = await processSdkPostback(req({ tx: "EARLY" }));
    expect(r).toMatchObject({ ok: true, status: "reversed", reason: "reversed_before_credit" });
  });

  it("quest_absorbed conversion: no debit, acknowledged for manual review", async () => {
    state.rpc = vi.fn().mockResolvedValue({ reversed: false, reason: "quest_absorbed_manual_review", debited: 0, conversionId: "c9", userId: null });
    const r = await processSdkPostback(req({ tx: "Q1", u: "q_abc" }));
    expect(r).toMatchObject({ ok: true, status: "duplicate", reason: "quest_absorbed_manual_review" });
    expect(state.rpc.mock.calls[0]![0].userId).toBeNull(); // quest token is not a user
  });

  it("survey-task token (st_): wallet never touched", async () => {
    const r = await processSdkPostback(req({ tx: "S1", u: "st_abc" }));
    expect(r).toMatchObject({ ok: true, reason: "survey_task_reversal_manual_review" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("RPC failure is NOT acknowledged so the network retries", async () => {
    state.rpc = vi.fn().mockRejectedValue(new Error("db down"));
    const r = await processSdkPostback(req({ tx: "T1" }));
    expect(r).toMatchObject({ ok: false, status: "rejected", reason: "reversal_failed" });
  });
});

describe("authentication", () => {
  it("strictAuth: failed verification writes no conversion row and calls nothing", async () => {
    state.adapter = adapter({ strictAuth: true });
    state.verify = false;
    const r = await processSdkPostback(req({ tx: "REAL-TX" }));
    expect(r).toMatchObject({ ok: false, status: "rejected" });
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.writes.filter((w) => w.table === "sdk_offerwall_conversions")).toHaveLength(0);
  });

  it("non-strict adapter: failed verification never reaches the wallet", async () => {
    state.verify = false;
    const r = await processSdkPostback(req({ tx: "T1" }));
    expect(r.ok).toBe(false);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
