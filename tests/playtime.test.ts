import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

/**
 * Playtime: iframe wall callback verification, callback_type handling, feed adapter. Pipeline runs against an
 * in-memory conversions table; the wallet RPCs are fakes.
 */

const APP_KEY = "iframe-app-key";
const APP_SECRET = "iframe-app-secret";
const TOKEN = "Tok-Abc123xyz";
const USER = "11111111-1111-1111-1111-111111111111";
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

const PROVIDER = {
  id: "prov-pt", slug: "playtime", name: "Playtime", enabled: true, status: "live",
  postback_auth_mode: "none", user_identity_mode: "user_uuid", dedupe_strategy: "transaction_id",
  dedupe_window_hours: 720, transaction_id_param: "offer_id", user_id_param: "user_id", reward_param: "payout",
  currency_per_usd: 1, reward_multiplier: 0.8, min_reward: 0, max_reward: null, rounding_mode: "nearest",
  postback_ip_allowlist: [] as string[],
  extra_config: { manual_review_over_usd: 5 }, postback_signature_secret_ref: null,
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


import { playtimeIframeSignature } from "@/lib/sdk-offerwall/adapters/playtime.server";
import { cleanPlaytimeClickUrl, playtimeAdapter } from "@/lib/offers/adapters/playtime.server";
import { appendAffSub4 } from "@/lib/offers/click-url";

function cb(over: Record<string, string> = {}, ip: string | null = "9.9.9.9") {
  const p: Record<string, string> = {
    user_id: USER, offer_id: "OFF1", offer_name: "Game", payout: "1.00", event: "level_5",
    callback_type: "3", appKey: APP_KEY, amount: "100", currency_name: "coins", token: TOKEN, ...over,
  };
  if (!("signature" in over)) p["signature"] = playtimeIframeSignature(p["user_id"]!, p["offer_id"]!, p["event"]!, APP_KEY, APP_SECRET);
  return { slug: "playtime", params: p, rawBody: "", headers: {}, sourceIp: ip };
}

beforeEach(() => {
  process.env["PLAYTIME_IFRAME_APP_KEY"] = APP_KEY;
  process.env["PLAYTIME_IFRAME_APP_SECRET"] = APP_SECRET;
  process.env["PLAYTIME_CALLBACK_TOKEN"] = TOKEN;
  PROVIDER.postback_ip_allowlist = [];
  db.conversions = [];
  db.seq = 0;
  fakes.credit = vi.fn(async ({ conversionId }: { conversionId: string }) => {
    const row = db.conversions.find((r) => r["id"] === conversionId)!;
    row["status"] = "credited";
    return { credited: true, reason: null, reward: 0, transactionId: "w1" };
  });
  fakes.reverse = vi.fn();
});

describe("iframe wall callback (callback_type=3)", () => {
  it("signature formula is sha1(user_id + offer_id + event + APP_KEY + APP_SECRET)", () => {
    const expected = createHash("sha1").update(`${USER}OFF1level_5${APP_KEY}${APP_SECRET}`).digest("hex");
    expect(playtimeIframeSignature(USER, "OFF1", "level_5", APP_KEY, APP_SECRET)).toBe(expected);
  });

  it("valid callback credits payout (USD) x 0.8 once; a repeat is a duplicate", async () => {
    const a = await processSdkPostback(cb());
    expect(a).toMatchObject({ ok: true, status: "credited" });
    expect(fakes.credit.mock.calls[0]![0].reward).toBeCloseTo(0.8, 4);
    const b = await processSdkPostback(cb());
    expect(b.status).toBe("duplicate");
    expect(fakes.credit).toHaveBeenCalledTimes(1);
  });

  it("another event of the same offer pays separately", async () => {
    await processSdkPostback(cb({ event: "level_1" }));
    await processSdkPostback(cb({ event: "level_5" }));
    expect(fakes.credit).toHaveBeenCalledTimes(2);
  });

  it("wrong signature / tampered payout / SDK-style signature: nothing written, nothing paid", async () => {
    expect((await processSdkPostback(cb({ signature: "0".repeat(40) }))).ok).toBe(false);
    const tampered = cb();
    tampered.params["event"] = "other"; // signed over level_5
    expect((await processSdkPostback(tampered)).ok).toBe(false);
    const sdkStyle = createHash("sha1").update(`${USER}OFF1100${APP_KEY}${APP_SECRET}`).digest("hex");
    expect((await processSdkPostback(cb({ signature: sdkStyle }))).ok).toBe(false);
    expect(fakes.credit).not.toHaveBeenCalled();
    expect(db.conversions).toHaveLength(0);
  });

  it("missing or wrong URL token is rejected", async () => {
    expect((await processSdkPostback(cb({ token: "" }))).ok).toBe(false);
    expect((await processSdkPostback(cb({ token: "bad" }))).ok).toBe(false);
    expect(db.conversions).toHaveLength(0);
  });

  it("appKey that is not ours is rejected", async () => {
    expect((await processSdkPostback(cb({ appKey: "someone-else" }))).ok).toBe(false);
    expect(db.conversions).toHaveLength(0);
  });

  it("IP allowlist is enforced only when configured", async () => {
    expect((await processSdkPostback(cb({}, "8.8.8.8"))).ok).toBe(true);
    PROVIDER.postback_ip_allowlist = ["1.2.3.4"];
    expect((await processSdkPostback(cb({ offer_id: "OFF2" }, "8.8.8.8"))).ok).toBe(false);
    expect((await processSdkPostback(cb({ offer_id: "OFF3" }, "1.2.3.4"))).ok).toBe(true);
  });

  it("zero payout never pays; above $5 is held for manual review", async () => {
    expect((await processSdkPostback(cb({ payout: "0", offer_id: "Z" }))).ok).toBe(false);
    const big = await processSdkPostback(cb({ payout: "6", offer_id: "BIG" }));
    expect(big).toMatchObject({ ok: true, status: "pending", reason: "manual_review" });
    expect(fakes.credit).not.toHaveBeenCalled();
  });
});

describe("API / other callback types are NEVER credited", () => {
  it("callback_type=1 with a valid token: payload logged, no credit", async () => {
    const r = await processSdkPostback(cb({ callback_type: "1", signature: "api-style-unverified" }));
    expect(r).toMatchObject({ ok: false, status: "rejected", reason: "api_callback_not_credited" });
    expect(fakes.credit).not.toHaveBeenCalled();
    expect(db.conversions).toHaveLength(1);
    expect(db.conversions[0]!["status"]).toBe("rejected");
    const stored = JSON.stringify(db.conversions[0]);
    expect(stored).toContain("OFF1"); // payload kept for review
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain("api-style-unverified"); // signature redacted
    expect(stored).not.toContain(APP_KEY);
  });

  it("callback_type=2 and a missing type are not credited either", async () => {
    expect((await processSdkPostback(cb({ callback_type: "2" }))).reason).toBe("unsupported_callback_type");
    expect((await processSdkPostback(cb({ callback_type: "", offer_id: "N" }))).reason).toBe("unsupported_callback_type");
    expect(fakes.credit).not.toHaveBeenCalled();
  });

  it("callback_type=1 without the token writes nothing", async () => {
    const r = await processSdkPostback(cb({ callback_type: "1", token: "bad" }));
    expect(r.ok).toBe(false);
    expect(db.conversions).toHaveLength(0);
  });
});

describe("feed adapter (provider stays disabled)", () => {
  const sample = {
    total_page: 1, page: 1,
    Offers: [
      { campaignId: "A1", totalPayout: 2, status: "active", campaignName: "Game A", description: "<p>Step 1<br/>Step 2</p>",
        app: { logo: "https://x/logo.png", packageName: "com.a" }, currency: { name: "USD" },
        payoutEvents: [{ event: "l1", eventTitle: "Level 1", payoutAmount: 0.5 }, { event: "l2", eventTitle: "Level 2", payoutAmount: 1.5 }],
        targeting: { os: "android", countries: [{ iso: "US" }, { iso: "IN" }] },
        tracking: { clickUrl: "http://t.example/c?clickId={clickId}&gaid={gaid}&sub1={sub1}&sub10={sub10}" } },
      { campaignId: "P1", totalPayout: 2, status: "paused", campaignName: "Paused", currency: { name: "USD" }, tracking: { clickUrl: "http://t/c?clickId={clickId}" } },
      { campaignId: "E1", totalPayout: 2, status: "active", campaignName: "Euro", currency: { name: "EUR" }, tracking: { clickUrl: "http://t/c?clickId={clickId}" } },
      { campaignId: "N1", totalPayout: 2, status: "active", campaignName: "NoClickId", currency: { name: "USD" }, tracking: { clickUrl: "http://t/c" } },
    ],
  };
  const provider = {} as never;

  it("sends the API keys as headers and maps active USD offers only", async () => {
    process.env["PLAYTIME_API_APP_KEY"] = "api-key";
    process.env["PLAYTIME_API_SECRET_KEY"] = "api-secret";
    const f = vi.fn(async () => new Response(JSON.stringify(sample)));
    vi.stubGlobal("fetch", f);
    const offers = await playtimeAdapter.fetchOffers(provider, { country: "IN" });
    expect(f).toHaveBeenCalledTimes(1);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toMatchObject({ AppKey: "api-key", AppSecretKey: "api-secret" });
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ externalOfferId: "A1", networkPayout: 2, devices: ["android"], countries: ["US", "IN"] });
    expect(offers[0]!.stepRewards).toEqual([{ step: "Level 1", reward: 0.5 }, { step: "Level 2", reward: 1.5 }]);
    expect(offers[0]!.clickUrl).toBe("http://t.example/c?clickId={clickId}&gaid=&sub1=&sub10=");
    expect(offers[0]!.description).toBe("Step 1\nStep 2");
    // country filter
    expect(await playtimeAdapter.fetchOffers(provider, { country: "DE" })).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("fails clearly without keys and on 401", async () => {
    delete process.env["PLAYTIME_API_APP_KEY"];
    await expect(playtimeAdapter.fetchOffers(provider)).rejects.toThrow(/not configured/);
    process.env["PLAYTIME_API_APP_KEY"] = "k";
    process.env["PLAYTIME_API_SECRET_KEY"] = "s";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 401 })));
    await expect(playtimeAdapter.fetchOffers(provider)).rejects.toThrow(/authentication failed/);
    vi.unstubAllGlobals();
  });

  it("click URL: {clickId} becomes the (encoded) user id, nothing else is touched", () => {
    expect(cleanPlaytimeClickUrl("http://t/c?clickId={clickId}&gaid={gaid}")).toBe("http://t/c?clickId={clickId}&gaid=");
    expect(appendAffSub4("http://t/c?clickId={clickId}&gaid=", "playtime", USER)).toBe(`http://t/c?clickId=${USER}&gaid=`);
    expect(appendAffSub4("http://t/c?clickId={clickId}", "playtime", "q_abc")).toBeNull(); // quest token blocked
  });
});
