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

import { clearSurveyProviderRowCache, fetchRapidoReachSurveys, SurveyNetworkUnavailable } from "@/lib/surveys/survey-feed.server";

const baseParams = {
  userId: "user-1",
  sessionId: "s1",
  ip: "1.2.3.4",
  countryCode: "IN",
  userAgent: "ua",
  city: "Mumbai",
  allowedNetworks: ["rapidoreach" as const],
};

function mockFetch(status: number, json: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(json), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("fetchRapidoReachSurveys", () => {
  beforeEach(() => {
    clearSurveyProviderRowCache(); // provider rows are cached for 60 s in production
    process.env.RAPIDOREACH_APP_KEY = "test-key-123";
    providerRow = { app_id: "APP1", enabled: true, status: "live", reward_multiplier: 0.8 };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps surveys: payout = CPI x multiplier, SurveyUrl unchanged, Link ignored, non-https skipped", async () => {
    mockFetch(200, {
      ErrorCode: "SUCCESS",
      Data: [
        { SurveyNumber: 11, SurveyUrl: "https://rr.example/s?x=1&y=2", Link: "https://internal/x", LOI: 7, CPI: 1, MatchingPercentage: 85 },
        { SurveyNumber: 12, SurveyUrl: "http://insecure/s", LOI: 5, CPI: 1 },
      ],
    });
    const res = await fetchRapidoReachSurveys(baseParams);
    expect(res).toHaveLength(1);
    expect(res[0]!.network).toBe("rapidoreach");
    expect(res[0]!.entryLink).toBe("https://rr.example/s?x=1&y=2");
    expect(res[0]!.payoutUsd).toBeCloseTo(0.8);
    expect(res[0]!.loi).toBe(7);
    expect(res[0]!.conversionRate).toBe(85);
  });

  it("sends key only in header, ENG-XX locale, no profile fields without profile", async () => {
    const f = mockFetch(200, { ErrorCode: "SUCCESS", Data: [{ SurveyNumber: 1, SurveyUrl: "https://a/b", LOI: 1, CPI: 1 }] });
    await fetchRapidoReachSurveys(baseParams);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.rapidoreach.com/getallsurveys-api");
    expect((init.headers as Record<string, string>)["X-RapidoReach-Api-Key"]).toBe("test-key-123");
    const body = JSON.parse(String(init.body));
    expect(JSON.stringify(body)).not.toContain("test-key-123");
    expect(body).toMatchObject({ UserId: "user-1", AppId: "APP1", IpAddress: "1.2.3.4", City: "Mumbai", CountryLanguageCode: "ENG-IN" });
    expect(body.DateOfBirth).toBeUndefined();
    expect(body.Gender).toBeUndefined();
    expect(body.ZipCode).toBeUndefined();
  });

  it("sends DateOfBirth / Gender when the profile exists", async () => {
    const f = mockFetch(200, { ErrorCode: "SUCCESS", Data: [{ SurveyNumber: 1, SurveyUrl: "https://a/b", LOI: 1, CPI: 1 }] });
    await fetchRapidoReachSurveys({
      ...baseParams,
      profile: { age: 30, gender: "male", birthDate: "1996-05-04T00:00:00Z", countryCode: "IN" },
    });
    const body = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.DateOfBirth).toBe("1996-05-04");
    expect(body.Gender).toBe("M");
  });

  it("NOT_FOUND and FRAUD_BLOCKED are unavailable, not errors", async () => {
    mockFetch(200, { ErrorCode: "NOT_FOUND" });
    await expect(fetchRapidoReachSurveys(baseParams)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    mockFetch(200, { ErrorCode: "FRAUD_BLOCKED" });
    await expect(fetchRapidoReachSurveys(baseParams)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
  });

  it("HTTP 400 COUNTRY_LANGUAGE_UNSUPPORTED is unavailable; other errors throw", async () => {
    mockFetch(400, { ErrorCode: "COUNTRY_LANGUAGE_UNSUPPORTED" });
    await expect(fetchRapidoReachSurveys(baseParams)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    mockFetch(500, {});
    const e = await fetchRapidoReachSurveys(baseParams).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(SurveyNetworkUnavailable);
    mockFetch(200, { ErrorCode: "WEIRD" });
    const e2 = await fetchRapidoReachSurveys(baseParams).catch((x) => x);
    expect(e2).not.toBeInstanceOf(SurveyNetworkUnavailable);
  });

  it("provider disabled -> unavailable without calling the API", async () => {
    providerRow = { app_id: "APP1", enabled: false, status: "draft", reward_multiplier: 0.8 };
    const f = mockFetch(200, { ErrorCode: "SUCCESS", Data: [] });
    await expect(fetchRapidoReachSurveys(baseParams)).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    expect(f).not.toHaveBeenCalled();
  });

  it("missing city -> unavailable without calling the API", async () => {
    const f = mockFetch(200, { ErrorCode: "SUCCESS", Data: [] });
    await expect(fetchRapidoReachSurveys({ ...baseParams, city: "" })).rejects.toBeInstanceOf(SurveyNetworkUnavailable);
    expect(f).not.toHaveBeenCalled();
  });
});
