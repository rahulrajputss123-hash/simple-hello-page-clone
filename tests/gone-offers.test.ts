import { describe, expect, it } from "vitest";
import {
  OFFER_GONE_AFTER_MS,
  OFFER_WARN_AFTER_MS,
  isOfferGone,
  limitKeepingPinned,
  offerNetworkState,
} from "@/lib/offers/gone-offers";

const latest = Date.parse("2026-12-30T03:00:00Z");
const map = new Map([["p1", latest]]);
const at = (msBefore: number) => new Date(latest - msBefore).toISOString();
const offer = (last_seen_at: string | null, over: Record<string, unknown> = {}) => ({
  source: "network",
  provider_id: "p1",
  last_seen_at,
  ...over,
});

describe("isOfferGone", () => {
  it("is gone only when more than 3 days behind the provider's newest offer", () => {
    expect(isOfferGone(offer(at(0)), map)).toBe(false);
    expect(isOfferGone(offer(at(OFFER_GONE_AFTER_MS)), map)).toBe(false);
    expect(isOfferGone(offer(at(OFFER_GONE_AFTER_MS + 1000)), map)).toBe(true);
    expect(isOfferGone(offer("2026-12-16T04:53:35Z"), map)).toBe(true); // Lootzen
  });

  it("never hides manual offers, unknown providers or missing dates", () => {
    const old = at(OFFER_GONE_AFTER_MS * 3);
    expect(isOfferGone(offer(old, { source: "manual" }), map)).toBe(false);
    expect(isOfferGone(offer(old, { provider_id: "p2" }), map)).toBe(false);
    expect(isOfferGone(offer(null), map)).toBe(false);
  });

  it("a provider that stopped syncing hides nothing", () => {
    const stopped = new Map([["p1", Date.parse("2026-11-01T00:00:00Z")]]);
    expect(isOfferGone(offer("2026-10-31T00:00:00Z"), stopped)).toBe(false);
  });
});

describe("offerNetworkState (admin)", () => {
  it("warns after 1 day and reports gone after 3 days", () => {
    expect(OFFER_WARN_AFTER_MS).toBe(86_400_000);
    expect(OFFER_GONE_AFTER_MS).toBe(3 * 86_400_000);
    expect(offerNetworkState(offer(at(OFFER_WARN_AFTER_MS)), map)).toBe("ok");
    expect(offerNetworkState(offer(at(OFFER_WARN_AFTER_MS + 1000)), map)).toBe("warning");
    expect(offerNetworkState(offer(at(OFFER_GONE_AFTER_MS + 1000)), map)).toBe("gone");
    expect(offerNetworkState(offer(at(OFFER_GONE_AFTER_MS * 2), { source: "manual" }), map)).toBe("ok");
  });
});

describe("limitKeepingPinned", () => {
  const list = ["a", "b", "c", "d"].map((externalOfferId) => ({ externalOfferId }));
  const ids = (l: Array<{ externalOfferId: string }>) => l.map((o) => o.externalOfferId);
  it("applies the cap and keeps offers with a task that rank beyond it", () => {
    expect(ids(limitKeepingPinned(list, 2, new Set()))).toEqual(["a", "b"]);
    expect(ids(limitKeepingPinned(list, 2, new Set(["d", "a"])))).toEqual(["a", "b", "d"]);
    expect(ids(limitKeepingPinned(list, 10, new Set(["d"])))).toEqual(["a", "b", "c", "d"]);
  });
});
