import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let providerRow: Record<string, unknown> | null = null;

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.maybeSingle = async () => ({ data: providerRow, error: null });
      return chain;
    },
  },
}));

import { clearSurveyProviderRowCache, fetchTimewallSurveys, SurveyNetworkUnavailable } from "@/lib/surveys/survey-feed.server";
import { timewallSdkAdapter, timewallSignature } from "@/lib/sdk-offerwall/adapters/timewall.server";

const params = {
  userId: "user-1",
  sessionId: "s",
  ip: "1.2.3.4",
  countryCode: "IN",
  userAgent: "Mozilla/5.0",
  allowedNetworks: ["timewall" as const],
};

function mockFetch(status: number, json: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(json), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("fetchTimewallSurveys", () => {
  beforeEach(() => {
    clearSurveyProviderRowCache();
    process.env.TIMEWALL_SURVEY_API_KEY = "api-key-1";
    providerRow = { app_id: "x", enabled: true, status: "testing", reward_multiplier: 0.8 };
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the end user's ip/user-agent with the key in the header only; payout = usd_rate x 0.8", async () => {
    const f = mockFetch(200, {
      success: true,
      prescreener_required: false,
      surveys: [
        { id: "abc", loi: 10, usd_rate: 1.4, currency_amount: 1400, link: "https://timesurveys.com/s/abc" },
        { id: "bad", loi: 1, usd_rate: 1, link: "http://insecure" },
      ],
    });
    const res = await fetchTimewallSurveys(params);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ id: "abc", network: "timewall", loi: 10, entryLink: "https://timesurveys.com/s/abc" });
    expect(res[0]!.payoutUsd).toBeCloseTo(1.12);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.timewall.io/get-surveys");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer api-key-1");
    expect(String(init.body)).not.toContain("api-key-1");
    expect(JSON.parse(String(init.body))).toMatchObject({ uid: "user-1", ip: "1.2.3.4", user_agent: "Mozilla/5.0" });
  });

  it("prescreener_required returns one profile card", async () => {
    mockFetch(200, {
      success: true,
      prescreener_required: true,
      surveys: [{ id: "a", loi: 5, usd_rate: 1, link: "https://timesurveys.com/s/p" }],
    });
    const res = await fetchTimewallSurveys(params);
    expect(res).toEqual([expect.objectContaining({ isProfile: true, payoutUsd: 0, entryLink: "https://timesurveys.com/s/p" })]);
  });

  it("empty list / disabled provider are unavailable, HTTP errors throw", async () => {
    mockFetch(200, { success: true, surveys: [] });
    await expect(fetchTimewallSurveys(params)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    mockFetch(401, {});
    await expect(fetchTimewallSurveys(params)).rejects.toThrow("HTTP 401");
    providerRow = { enabled: false };
    clearSurveyProviderRowCache();
    const f = mockFetch(200, {});
    await expect(fetchTimewallSurveys(params)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("timewall postback verification (two placements)", () => {
  const provider = { postback_signature_secret_ref: "TIMEWALL_SECRET_KEY" } as never;
  const parse = (payload: Record<string, string>) => timewallSdkAdapter.parsePostback!(provider, payload);
  const base = { userid: "u1", txid: "t1", revenue: "0.5", type: "credit" };
  const hash = (secret: string) => createHash("sha256").update(`u10.5${secret}`).digest("hex");

  beforeEach(() => {
    process.env.TIMEWALL_SECRET_KEY = "wall-secret";
    process.env.TIMEWALL_SURVEY_SECRET_KEY = "survey-secret";
  });

  it("accepts the hash of either placement secret", () => {
    for (const secret of ["wall-secret", "survey-secret"]) {
      expect(parse({ ...base, hash: hash(secret) })).toMatchObject({ providerTransactionId: "t1", currencyAmount: 0.5 });
    }
  });

  it("accepts a correct signature (base URL + sorted name+value)", () => {
    const signature = createHmac("sha256", "survey-secret")
      .update("https://cashgpt.in/api/public/offerwall/timewallrevenue0.5txidt1typecredituseridu1")
      .digest("hex");
    expect(timewallSignature({ ...base, signature }, "survey-secret")).toBe(signature);
    expect(parse({ ...base, signature })).toMatchObject({ providerTransactionId: "t1", currencyAmount: 0.5 });
  });

  it("rejects wrong or missing proofs", () => {
    for (const extra of [{}, { hash: hash("other") }, { signature: "00".repeat(32) }] as Array<Record<string, string>>) {
      expect(parse({ ...base, ...extra })).toMatchObject({ providerTransactionId: "", currencyAmount: 0 });
    }
  });
});
