import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

/**
 * RapidoReach: caller verification (IP + URL token + both hashes), status handling (C/F/P/R, test),
 * manual-review cap, secret redaction, and the Vercel client-IP rule. Pipeline runs against an
 * in-memory conversions table; the wallet RPCs are fakes.
 */

const APP_KEY = "test-app-key";
const APP_SECRET = "test-app-secret";
const TOKEN = "Tok-Abc123xyz";
const GOOD_IP = "62.171.147.161";
const USER = "11111111-1111-1111-1111-111111111111";
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

const PROVIDER = {
  id: "prov-rr", slug: "rapidoreach", name: "RapidoReach", enabled: true, status: "live",
  postback_auth_mode: "none", user_identity_mode: "user_uuid", dedupe_strategy: "transaction_id",
  dedupe_window_hours: 720, transaction_id_param: "transactionId", user_id_param: "endUserId", reward_param: "amt",
  currency_per_usd: 1, reward_multiplier: 0.8, min_reward: 0, max_reward: null, rounding_mode: "nearest",
  postback_ip_allowlist: ["62.171.147.161", "161.97.78.55", "173.212.227.149", "75.119.139.250", "75.119.139.251", "89.250.70.73"],
  extra_config: { manual_review_over_usd: 5 }, postback_signature_secret_ref: "RAPIDOREACH_APP_SECRET",
};

type Row = Record<string, unknown>;
const db = { conversions: [] as Row[], seq: 0 };
const fakes = {
  credit: vi.fn(),
  reverse: vi.fn(),
};

class Q {
  private filters: Array<[string, unknown]> = [];
  private op: "select" | "insert" | "update" | "upsert" = "select";
  private payload: Row = {};
  constructor(private table: string) {}
  select() { return this; }
  eq(c: string, v: unknown) { this.filters.push([c, v]); return this; }
  gte() { return this; }
  insert(p: Row) { this.op = "insert"; this.payload = p; return this; }
  upsert(p: Row) { this.op = "upsert"; this.payload = p; return this; }
  update(p: Row) { this.op = "update"; this.payload = p; return this; }
  private rows() { return db.conversions.filter((r) => this.filters.every(([c, v]) => r[c] === v)); }
  private clash(p: Row) {
    return db.conversions.some((r) => r["provider_id"] === p["provider_id"] && r["provider_transaction_id"] === p["provider_transaction_id"]);
  }
  async maybeSingle() {
    if (this.table === "sdk_offerwall_providers") return { data: PROVIDER, error: null };
    if (this.table === "profiles") return { data: { id: USER }, error: null };
    if (this.table !== "sdk_offerwall_conversions") return { data: null, error: null };
    if (this.op === "insert") {
      if (this.clash(this.payload)) return { data: null, error: { code: "23505", message: "dup" } };
      const row = { id: `conv-${++db.seq}`, ...this.payload };
      db.conversions.push(row);
      return { data: { id: row.id }, error: null };
    }
    return { data: this.rows()[0] ?? null, error: null };
  }
  then(resolve: (v: unknown) => unknown) {
    if (this.table === "sdk_offerwall_conversions") {
      if (this.op === "upsert") {
        if (!this.clash(this.payload)) db.conversions.push({ id: `conv-${++db.seq}`, ...this.payload });
      } else if (this.op === "update") {
        for (const r of this.rows()) Object.assign(r, this.payload);
      }
    }
    return Promise.resolve({ data: this.table === "quests" ? [] : null, error: null }).then(resolve);
  }
}

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: (t: string) => new Q(t) } }));
vi.mock("@/lib/coinquest.server", () => ({ payReferralMilestone: vi.fn() }));
vi.mock("@/lib/automation/logs.server", () => ({ logAutomation: vi.fn() }));
vi.mock("@/lib/tasks/engine.server", () => ({ recordTaskEvent: vi.fn() }));
vi.mock("@/lib/quests.server", () => ({ endActiveTimeGraceImpl: vi.fn() }));
vi.mock("@/lib/wallet/rpc.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/wallet/rpc.server")>("@/lib/wallet/rpc.server");
  return {
    ...actual,
    creditSdkConversionRpc: (...a: unknown[]) => fakes.credit(...a),
    reverseSdkConversionRpc: (...a: unknown[]) => fakes.reverse(...a),
    walletApply: vi.fn(),
  };
});

import { processSdkPostback } from "@/lib/automation/postback.server";
import { trustedClientIp } from "@/lib/automation/client-ip";
import { handleSdkPostbackRequest } from "@/lib/automation/sdk-postback-http.server";

function cb(over: Record<string, string> = {}, ip = GOOD_IP) {
  const txId = over["transactionId"] ?? "TX-1";
  const params: Record<string, string> = {
    transactionId: txId, endUserId: USER, status: "C", amt: "1.00",
    offerHash: md5(txId + APP_KEY), txnHash: md5(txId + APP_SECRET), token: TOKEN, ...over,
  };
  return { slug: "rapidoreach", params, rawBody: "", headers: {}, sourceIp: ip };
}

beforeEach(() => {
  process.env["RAPIDOREACH_APP_KEY"] = APP_KEY;
  process.env["RAPIDOREACH_APP_SECRET"] = APP_SECRET;
  process.env["RAPIDOREACH_CALLBACK_TOKEN"] = TOKEN;
  db.conversions = [];
  db.seq = 0;
  fakes.credit = vi.fn(async ({ conversionId }: { conversionId: string }) => {
    const row = db.conversions.find((r) => r["id"] === conversionId)!;
    row["status"] = "credited";
    return { credited: true, reason: null, reward: 0, transactionId: "w1" };
  });
  fakes.reverse = vi.fn().mockResolvedValue({ reversed: true, reason: "reversed", debited: 0.8, conversionId: "conv-1", userId: USER });
});

describe("caller verification (nothing is written, nothing is paid)", () => {
  const untouched = () => {
    expect(fakes.credit).not.toHaveBeenCalled();
    expect(fakes.reverse).not.toHaveBeenCalled();
    expect(db.conversions).toHaveLength(0);
  };

  it("rejects an IP that is not a RapidoReach IP", async () => {
    const r = await processSdkPostback(cb({}, "8.8.8.8"));
    expect(r).toMatchObject({ ok: false, status: "rejected" });
    untouched();
  });

  it("rejects when the IP is unknown", async () => {
    const r = await processSdkPostback({ ...cb(), sourceIp: null });
    expect(r.ok).toBe(false);
    untouched();
  });

  it("rejects a wrong or missing URL token", async () => {
    expect((await processSdkPostback(cb({ token: "nope" }))).ok).toBe(false);
    expect((await processSdkPostback(cb({ token: "" }))).ok).toBe(false);
    expect((await processSdkPostback(cb({ token: TOKEN.toLowerCase() }))).ok).toBe(false); // case-sensitive
    untouched();
  });

  it("rejects when either hash is wrong", async () => {
    expect((await processSdkPostback(cb({ offerHash: "0".repeat(32) }))).ok).toBe(false);
    expect((await processSdkPostback(cb({ txnHash: "0".repeat(32) }))).ok).toBe(false);
    untouched();
  });

  it("a bad caller cannot pre-block a real transaction id", async () => {
    await processSdkPostback(cb({ transactionId: "REAL-1", token: "nope" }));
    expect(db.conversions).toHaveLength(0);
    const ok = await processSdkPostback(cb({ transactionId: "REAL-1" }));
    expect(ok).toMatchObject({ ok: true, status: "credited" });
  });
});

describe("status handling", () => {
  it("C credits once (amt in USD x 0.8) and a repeat is a duplicate", async () => {
    const a = await processSdkPostback(cb({ amt: "1.00" }));
    expect(a).toMatchObject({ ok: true, status: "credited" });
    expect(fakes.credit).toHaveBeenCalledTimes(1);
    expect(fakes.credit.mock.calls[0]![0].reward).toBeCloseTo(0.8, 4);
    const b = await processSdkPostback(cb({ amt: "1.00" }));
    expect(b).toMatchObject({ ok: true, status: "duplicate" });
    expect(fakes.credit).toHaveBeenCalledTimes(1);
  });

  it("F (screenout) and P (overquota) never pay", async () => {
    const f = await processSdkPostback(cb({ transactionId: "F1", status: "F", amt: "0.50" }));
    expect(f).toMatchObject({ ok: false, status: "rejected", reason: "screenout" });
    const p = await processSdkPostback(cb({ transactionId: "P1", status: "P", amt: "0.50" }));
    expect(p).toMatchObject({ ok: false, status: "rejected", reason: "overquota" });
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("C after F on the SAME transactionId still pays (once)", async () => {
    await processSdkPostback(cb({ transactionId: "SAME", status: "F", amt: "0" }));
    expect(fakes.credit).not.toHaveBeenCalled();
    const c = await processSdkPostback(cb({ transactionId: "SAME", status: "C", amt: "2.00" }));
    expect(c).toMatchObject({ ok: true, status: "credited" });
    expect(fakes.credit).toHaveBeenCalledTimes(1);
    const again = await processSdkPostback(cb({ transactionId: "SAME", status: "C", amt: "2.00" }));
    expect(again.status).toBe("duplicate");
    expect(fakes.credit).toHaveBeenCalledTimes(1);
  });

  it("test callbacks (test=1 or TEST- prefix) are never credited", async () => {
    const a = await processSdkPostback(cb({ test: "1" }));
    expect(a).toMatchObject({ ok: true, reason: "test_callback" });
    const b = await processSdkPostback(cb({ transactionId: "TEST-ABC" }));
    expect(b).toMatchObject({ ok: true, reason: "test_callback" });
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("unknown status never pays", async () => {
    const r = await processSdkPostback(cb({ status: "Z" }));
    expect(r).toMatchObject({ ok: false, reason: "unknown_status" });
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("R reverses through sdk_conversion_reverse (never credits, callback amount ignored)", async () => {
    const r = await processSdkPostback(cb({ status: "R", amt: "-9.99" }));
    expect(r).toMatchObject({ ok: true, status: "reversed" });
    expect(fakes.reverse).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(fakes.reverse.mock.calls[0]![0])).not.toContain("9.99");
    expect(fakes.credit).not.toHaveBeenCalled();
  });
});

describe("manual-review cap ($5, provider.extra_config.manual_review_over_usd)", () => {
  it("above the cap: not credited, not rejected, left pending", async () => {
    const r = await processSdkPostback(cb({ transactionId: "BIG", amt: "6.00" }));
    expect(r).toMatchObject({ ok: true, status: "pending", reason: "manual_review" });
    expect(fakes.credit).not.toHaveBeenCalled();
    const row = db.conversions[0]!;
    expect(row["status"]).toBe("pending");
    expect(row["reject_reason"]).toBe("manual_review_amount_cap");
    // redelivery stays a duplicate (no second row, no credit)
    expect((await processSdkPostback(cb({ transactionId: "BIG", amt: "6.00" }))).status).toBe("duplicate");
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("exactly at the cap still credits", async () => {
    const r = await processSdkPostback(cb({ transactionId: "AT5", amt: "5.00" }));
    expect(r).toMatchObject({ ok: true, status: "credited" });
  });
});

describe("secrets are never stored", () => {
  it("raw_payload has no token or hashes", async () => {
    await processSdkPostback(cb({ transactionId: "S1" }));
    const stored = JSON.stringify(db.conversions);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(md5("S1" + APP_KEY));
    expect(stored).not.toContain(md5("S1" + APP_SECRET));
  });
});

describe("client IP behind Vercel", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("ignores a spoofed cf-connecting-ip", () => {
    expect(trustedClientIp(h({ "cf-connecting-ip": GOOD_IP, "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(trustedClientIp(h({ "cf-connecting-ip": GOOD_IP }))).toBeNull();
  });
  it("prefers x-vercel-forwarded-for, then x-real-ip, then the first x-forwarded-for entry", () => {
    expect(trustedClientIp(h({ "x-vercel-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2" }))).toBe("1.1.1.1");
    expect(trustedClientIp(h({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" }))).toBe("2.2.2.2");
    expect(trustedClientIp(h({ "x-forwarded-for": "3.3.3.3, 4.4.4.4" }))).toBe("3.3.3.3");
  });
});

describe("HTTP layer (as RapidoReach calls it)", () => {
  /** RapidoReach appends "?cmd=C&userId=..." after the URL we configure. */
  function http(path: string, query: Record<string, string>, headers: Record<string, string>, pathParams: Record<string, string> = {}) {
    const qs = new URLSearchParams(query).toString();
    return handleSdkPostbackRequest(
      new Request(`https://cashgpt.in${path}?${qs}`, { headers }),
      "rapidoreach",
      pathParams,
    );
  }
  const q = (over: Record<string, string> = {}) => {
    const txId = over["transactionId"] ?? "HTTP-1";
    return {
      cmd: "C", status: "C", userId: "x-app-y", endUserId: USER, amt: "1.00", currencyAmt: "100",
      offerInvitationId: txId, transactionId: txId, offerHash: md5(txId + APP_KEY), txnHash: md5(txId + APP_SECRET),
      intergrationMethod: "IFRAME", ...over,
    };
  };

  it("token in the URL PATH + official IP behind Vercel -> 200 and credited", async () => {
    const res = await http("/api/public/offerwall/rapidoreach/" + TOKEN, q(), { "x-real-ip": GOOD_IP }, { token: TOKEN });
    expect(res.status).toBe(200);
    expect(fakes.credit).toHaveBeenCalledTimes(1);
  });

  it("an outside IP is rejected (400) even with a valid token and hashes", async () => {
    const res = await http("/api/public/offerwall/rapidoreach/" + TOKEN, q(), { "x-real-ip": "8.8.8.8" }, { token: TOKEN });
    expect(res.status).toBe(400);
    expect(fakes.credit).not.toHaveBeenCalled();
    expect(db.conversions).toHaveLength(0);
  });

  it("spoofing cf-connecting-ip / a fake first x-forwarded-for does not help", async () => {
    const res = await http("/api/public/offerwall/rapidoreach/" + TOKEN, q(), { "x-real-ip": "8.8.8.8", "cf-connecting-ip": GOOD_IP }, { token: TOKEN });
    expect(res.status).toBe(400);
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("a wrong path token is rejected", async () => {
    const res = await http("/api/public/offerwall/rapidoreach/wrong", q(), { "x-real-ip": GOOD_IP }, { token: "wrong" });
    expect(res.status).toBe(400);
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("the ?token= query form still works for the generic route", async () => {
    const res = await http("/api/public/offerwall/rapidoreach", { ...q({ transactionId: "HTTP-Q" }), token: TOKEN }, { "x-real-ip": GOOD_IP });
    expect(res.status).toBe(200);
    expect(fakes.credit).toHaveBeenCalledTimes(1);
  });

  it("screenout is acknowledged with 200 but pays nothing; the dashboard test callback pays nothing", async () => {
    const f = await http("/api/public/offerwall/rapidoreach/" + TOKEN, q({ cmd: "F", status: "F", transactionId: "HTTP-F" }), { "x-real-ip": GOOD_IP }, { token: TOKEN });
    expect(f.status).toBe(200);
    const t = await http("/api/public/offerwall/rapidoreach/" + TOKEN, q({ transactionId: "TEST-HTTP-T", test: "1" }), { "x-real-ip": GOOD_IP }, { token: TOKEN });
    expect(t.status).toBe(200);
    expect(fakes.credit).not.toHaveBeenCalled();
  });
});
