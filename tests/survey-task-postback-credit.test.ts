import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

/**
 * processSurveyTaskPostback: the fixed survey-task reward is credited through walletApply
 * (user_transactions does not exist in production). Pure unit test: an in-memory fake replaces
 * Supabase, and walletApply is a fake ledger with the same idempotency rule as wallet_apply
 * (user, source, kind, reference_id).
 */

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let idCounter = 0;

const wallet = {
  ledger: [] as Array<{ userId: string; source: string; kind: string; referenceId: string | null; amount: number }>,
  calls: [] as Array<Record<string, unknown>>,
  failWith: null as string | null,
};
const logAutomation = vi.fn();

class Builder {
  private op: "select" | "insert" | "update" | "delete" = "select";
  private filters: Array<[string, unknown]> = [];
  private payload: Row = {};
  constructor(private table: string) {}
  select() { return this; }
  insert(p: Row) { this.op = "insert"; this.payload = p; return this; }
  update(p: Row) { this.op = "update"; this.payload = p; return this; }
  delete() { this.op = "delete"; return this; }
  eq(col: string, val: unknown) { this.filters.push([col, val]); return this; }
  maybeSingle() { return Promise.resolve(this.exec(true)); }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
    return Promise.resolve(this.exec(false)).then(res, rej);
  }
  private matches(row: Row) { return this.filters.every(([c, v]) => row[c] === v); }
  private exec(single: boolean): { data: unknown; error: { message: string } | null } {
    const rows = (tables[this.table] ??= []);
    if (this.op === "insert") {
      if (
        this.table === "survey_task_completions" &&
        rows.some((r) => r["network"] === this.payload["network"] && r["provider_transaction_id"] === this.payload["provider_transaction_id"])
      ) {
        return { data: null, error: { message: "duplicate key value violates unique constraint" } };
      }
      const row = { id: `${this.table}-${++idCounter}`, ...this.payload };
      rows.push(row);
      return { data: single ? { id: row.id } : [row], error: null };
    }
    if (this.op === "update") {
      for (const r of rows.filter((x) => this.matches(x))) Object.assign(r, this.payload);
      return { data: null, error: null };
    }
    if (this.op === "delete") {
      tables[this.table] = rows.filter((x) => !this.matches(x));
      return { data: null, error: null };
    }
    const found = rows.filter((x) => this.matches(x));
    return { data: single ? (found[0] ?? null) : found, error: null };
  }
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (t: string) => new Builder(t) },
}));
vi.mock("@/lib/coinquest.server", () => ({ payReferralMilestone: vi.fn() }));
vi.mock("@/lib/sdk-offerwall/registry.server", () => ({ getSdkAdapter: vi.fn() }));
vi.mock("@/lib/automation/logs.server", () => ({ logAutomation: (...a: unknown[]) => logAutomation(...a) }));
vi.mock("@/lib/wallet/rpc.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/wallet/rpc.server")>("@/lib/wallet/rpc.server");
  return {
    ...actual,
    creditSdkConversionRpc: vi.fn(),
    walletApply: async (input: {
      userId: string; amount: number; source: string; kind: string; referenceId?: string | null;
    }) => {
      wallet.calls.push(input as unknown as Record<string, unknown>);
      if (wallet.failWith) throw new Error(wallet.failWith);
      const ref = input.referenceId ?? null;
      const dup = ref && wallet.ledger.some(
        (l) => l.userId === input.userId && l.source === input.source && l.kind === input.kind && l.referenceId === ref,
      );
      if (dup) return { duplicate: true, transactionId: "tx-existing", amount: input.amount, walletBalance: 0, heldBalance: 0, previousLifetimeEarned: 0 };
      wallet.ledger.push({ userId: input.userId, source: input.source, kind: input.kind, referenceId: ref, amount: input.amount });
      (tables["wallet_transactions"] ??= []).push({
        id: `tx-${wallet.ledger.length}`, user_id: input.userId, source: input.source, kind: input.kind,
        reference_id: ref, status: "completed", amount: input.amount,
      });
      return { duplicate: false, transactionId: `tx-${wallet.ledger.length}`, amount: input.amount, walletBalance: 0, heldBalance: 0, previousLifetimeEarned: 0 };
    },
  };
});

import { processSurveyTaskPostback } from "@/lib/automation/postback.server";
import { deterministicReferenceId } from "@/lib/wallet/rpc.server";

const provider = {
  id: "prov-cpx", slug: "cpxresearch", currency_per_usd: 1, reward_multiplier: 1,
  min_reward: 0, max_reward: null, rounding_mode: "round",
} as never;
const USER = "user-1";
const TASK = "task-1";
const KEY = "CPX-TXN-1";

function run(over: { key?: string; raw?: Record<string, unknown>; conversionId?: string } = {}) {
  const key = over.key ?? KEY;
  return processSurveyTaskPostback(
    provider,
    { slug: "cpxresearch", params: {}, rawBody: "", headers: {}, sourceIp: null },
    { providerTransactionId: key, providerUserRef: "q_tok", currencyAmount: 0.3, raw: (over.raw ?? {}) as never },
    USER,
    TASK,
    over.conversionId ?? "conv-1",
    0.3,
    key,
  );
}

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  tables["survey_tasks"] = [{ id: TASK, is_active: true, reward_amount: 0.5, title: "CPX Survey", network: "cpx" }];
  tables["sdk_offerwall_conversions"] = [
    { id: "conv-1", provider_id: "prov-cpx", provider_transaction_id: KEY, status: "quest_absorbed" },
  ];
  wallet.ledger = [];
  wallet.calls = [];
  wallet.failWith = null;
  logAutomation.mockReset();
  idCounter = 0;
});

describe("reference id formula", () => {
  it("equals md5('cpx:survey_task:' || key)::uuid", () => {
    const h = createHash("md5").update(`cpx:survey_task:${KEY}`).digest("hex");
    const sql = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    expect(deterministicReferenceId("cpx", "survey_task", KEY)).toBe(sql);
  });
});

describe("credit", () => {
  it("credits the fixed reward once through the wallet", async () => {
    const r = await run();
    expect(r).toMatchObject({ ok: true, status: "credited", reward: 0.5 });
    expect(wallet.ledger).toHaveLength(1);
    expect(wallet.calls[0]).toMatchObject({
      userId: USER, amount: 0.5, source: "task", kind: "earned",
      description: "Survey task completed: CPX Survey",
      referenceId: deterministicReferenceId("cpx", "survey_task", KEY),
    });
    expect(tables["survey_task_completions"]).toHaveLength(1);
    expect(tables["sdk_offerwall_conversions"]![0]).toMatchObject({ status: "credited", reward_amount: 0.5 });
  });

  it("the same postback twice credits once (second is duplicate)", async () => {
    await run();
    const second = await run({ conversionId: "conv-2" });
    expect(second).toMatchObject({ ok: true, status: "duplicate" });
    expect(wallet.ledger).toHaveLength(1);
    expect(tables["survey_task_completions"]).toHaveLength(1);
  });

  it("a wallet duplicate (already credited by reference id) is success, not an error", async () => {
    wallet.ledger.push({
      userId: USER, source: "task", kind: "earned",
      referenceId: deterministicReferenceId("cpx", "survey_task", KEY), amount: 0.5,
    });
    const r = await run();
    expect(r).toMatchObject({ ok: true, status: "credited" });
    expect(wallet.ledger).toHaveLength(1);
  });

  it("walletApply failure leaves no completion row and the retry pays", async () => {
    wallet.failWith = "WALLET_RPC_DOWN";
    const failed = await run();
    expect(failed).toEqual({ ok: false, status: "rejected", reason: "credit_failed" });
    expect(tables["survey_task_completions"]).toHaveLength(0);
    expect(wallet.ledger).toHaveLength(0);
    // conversion row moved off the transaction id so the generic duplicate check lets a retry in
    const conv = tables["sdk_offerwall_conversions"]![0]!;
    expect(conv["provider_transaction_id"]).not.toBe(KEY);
    expect(conv).toMatchObject({ status: "rejected", reject_reason: "credit_failed" });
    expect(logAutomation).toHaveBeenCalledWith(expect.objectContaining({ status: "error", eventType: "survey_task" }));

    // CPX retries after the wallet recovers
    wallet.failWith = null;
    const retry = await run({ conversionId: "conv-2" });
    expect(retry).toMatchObject({ ok: true, status: "credited", reward: 0.5 });
    expect(wallet.ledger).toHaveLength(1);
    expect(tables["survey_task_completions"]).toHaveLength(1);
  });
});

describe("reversal (type=chargeback)", () => {
  const chargeback = { type: "chargeback" };

  it("debits the credited reward once with its own reference id and marks the completion reversed", async () => {
    await run();
    const r = await run({ raw: chargeback, conversionId: "conv-3" });
    expect(r).toMatchObject({ ok: true, status: "credited", reason: "reversal_processed" });

    expect(wallet.ledger).toHaveLength(2);
    expect(wallet.calls[1]).toMatchObject({
      userId: USER, amount: -0.5, source: "task", kind: "reversal",
      referenceId: deterministicReferenceId("cpx", "survey_task_reversal", KEY),
      lifetimeEarnedDelta: -0.5, allowNegative: true,
    });
    expect(tables["survey_task_completions"]![0]).toMatchObject({ status: "reversed" });
    expect(tables["survey_task_completions"]![0]!["reversed_at"]).toBeTruthy();
  });

  it("a repeated chargeback does not debit twice", async () => {
    await run();
    await run({ raw: chargeback, conversionId: "conv-3" });
    await run({ raw: chargeback, conversionId: "conv-4" });
    expect(wallet.ledger.filter((l) => l.kind === "reversal")).toHaveLength(1);
  });

  it("does NOT debit a completion that was never credited (pre-fix rows)", async () => {
    tables["survey_task_completions"] = [
      { id: "old-1", user_id: USER, survey_task_id: TASK, network: "cpx", provider_transaction_id: KEY,
        reward_paid: 0.5, status: "completed", wallet_transaction_id: null },
    ];
    const r = await run({ raw: chargeback });
    expect(r).toMatchObject({ ok: true, reason: "reversal_processed" });
    expect(wallet.calls).toHaveLength(0);
    expect(tables["survey_task_completions"]![0]).toMatchObject({ status: "reversed" });
  });

  it("reverses a completion credited by the earlier path (wallet_transaction_id set)", async () => {
    tables["survey_task_completions"] = [
      { id: "old-2", user_id: USER, survey_task_id: TASK, network: "cpx", provider_transaction_id: KEY,
        reward_paid: 0.5, status: "completed", wallet_transaction_id: "wt-1" },
    ];
    await run({ raw: chargeback });
    expect(wallet.calls).toHaveLength(1);
    expect(wallet.calls[0]).toMatchObject({ amount: -0.5, kind: "reversal" });
  });

  it("wallet failure on reversal logs an error and leaves the completion as completed", async () => {
    await run();
    wallet.failWith = "WALLET_RPC_DOWN";
    await run({ raw: chargeback, conversionId: "conv-3" });
    expect(tables["survey_task_completions"]![0]).toMatchObject({ status: "completed" });
    expect(logAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ status: "error", message: expect.stringContaining("Failed to reverse") }),
    );
  });
});
