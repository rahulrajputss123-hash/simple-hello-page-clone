import { describe, expect, it } from "vitest";
import { PROVIDER_API_LIMITS, createLocalLimiter, isRateLimitMessage } from "@/lib/offers/provider-rate-limits";
import { ProviderRateLimitedError } from "@/lib/offers/provider-errors";
import { isForeignKeyViolation } from "@/lib/quests/active-time.server";
import { readFileSync } from "node:fs";

describe("provider limits", () => {
  it("stay below the published limits", () => {
    expect(PROVIDER_API_LIMITS["gemiad"]!.max).toBeLessThan(5);
    expect(PROVIDER_API_LIMITS["gemiad"]!.windowSeconds).toBe(60);
    expect(PROVIDER_API_LIMITS["adswedmedia"]!.max).toBeLessThan(20);
    expect(PROVIDER_API_LIMITS["adswedmedia"]!.windowSeconds).toBe(3600);
  });

  it("local limiter allows max calls per window, then returns a retry time, then frees up", () => {
    let t = 1_000_000;
    const reserve = createLocalLimiter(() => t);
    const limit = { max: 2, windowSeconds: 60 };
    expect(reserve("x", limit)).toBe(0);
    t += 10_000;
    expect(reserve("x", limit)).toBe(0);
    t += 10_000;
    expect(reserve("x", limit)).toBe(40); // oldest call leaves the window in 40 s
    expect(reserve("other", limit)).toBe(0); // per provider
    t += 41_000;
    expect(reserve("x", limit)).toBe(0);
  });

  it("recognises rate limit messages from adapters", () => {
    expect(isRateLimitMessage("GemiAd rate limit exceeded (5 req/min). Serving cached feed if available.")).toBe(true);
    expect(isRateLimitMessage("AdswedMedia rate limit reached (max 20 requests per 60 minutes).")).toBe(true);
    expect(isRateLimitMessage("GemiAd authentication failed")).toBe(false);
  });

  it("ProviderRateLimitedError carries the retry time", () => {
    const e = new ProviderRateLimitedError("gemiad", 42);
    expect(e.retryAfterSeconds).toBe(42);
    expect(e.providerSlug).toBe("gemiad");
    expect(e.kind).toBe("rate_limited");
  });
});

describe("feed refresh wiring (source guards)", () => {
  const src = readFileSync("src/lib/offers/feed-cache.server.ts", "utf8");
  it("reserves a slot before the adapter call and defers instead of recording a failure", () => {
    expect(src.indexOf("await reserveProviderCallOrThrow(provider.slug)")).toBeGreaterThan(-1);
    expect(src.indexOf("await reserveProviderCallOrThrow(provider.slug)")).toBeLessThan(src.indexOf("adapter.fetchOffers("));
    const handler = src.slice(src.indexOf("err instanceof ProviderRateLimitedError || isRateLimitMessage"));
    expect(handler.indexOf("deferFeedRefresh(")).toBeLessThan(handler.indexOf("recordRefreshFailure("));
  });
  it("availability RPC is chunked and always passes the full keep list", () => {
    expect(src).toContain("AVAILABILITY_CHUNK = 2000");
    expect(src).toContain("p_keep_offer_ids: keepIds");
    expect(src).not.toContain("p_keep_offer_ids: null");
  });
});

describe("active time ping: missing profile", () => {
  it("detects foreign key violations", () => {
    expect(isForeignKeyViolation({ code: "23503" })).toBe(true);
    expect(isForeignKeyViolation({ message: 'insert or update on table "quest_active_time_progress" violates foreign key constraint "x"' })).toBe(true);
    expect(isForeignKeyViolation({ code: "42501", message: "denied" })).toBe(false);
    expect(isForeignKeyViolation(null)).toBe(false);
  });
  it("ping retries once after creating the profile", () => {
    const src = readFileSync("src/lib/quests/active-time.server.ts", "utf8");
    expect(src).toContain("await ensureProfileRow(userId)");
    expect(src.match(/rpc\("ping_active_time", params\)/g)?.length).toBe(2);
  });
});
