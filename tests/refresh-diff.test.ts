import { describe, expect, it } from "vitest";
import {
  OFFER_FULL_TOUCH_MS,
  availabilityNeedsWrite,
  offerRowChanged,
  planOfferWrites,
  stableHash,
} from "@/lib/offers/refresh-diff";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const fresh = new Date(NOW - 60 * 60 * 1000).toISOString(); // 1 h old
const stale = new Date(NOW - OFFER_FULL_TOUCH_MS - 1000).toISOString();

const base = {
  external_offer_id: "a1",
  title: "Install App",
  click_url: "https://x.test/c?o=1",
  network_payout: 1.25,
  revenue_share: 0.8,
  reward_amount: 1,
  devices: ["android", "ios"],
  category: "app",
  icon: "gift",
  is_active: true,
  image_url: "https://img/1.webp",
  is_multi_step: false,
  is_casino: false,
};
const stored = (over: Record<string, unknown> = {}) => ({ id: "uuid-1", last_seen_at: fresh, ...base, ...over });

describe("offerRowChanged", () => {
  it("identical rows (string/number types from PostgREST, device order) are unchanged", () => {
    expect(offerRowChanged({ ...base }, stored({ network_payout: "1.25", reward_amount: "1.000000", devices: ["ios", "android"] }))).toBe(false);
  });
  it.each([
    ["title", { title: "Install App 2" }],
    ["click_url", { click_url: "https://x.test/c?o=2" }],
    ["reward", { reward_amount: 1.1 }],
    ["payout", { network_payout: 2 }],
    ["devices", { devices: ["android"] }],
    ["image_url", { image_url: "https://img/2.webp" }],
    ["is_active", { is_active: false }],
  ])("detects a changed %s", (_name, over) => {
    expect(offerRowChanged({ ...base }, stored(over))).toBe(true);
  });
  it("fields removed on purpose (admin-locked category/casino) never trigger a write", () => {
    const { category: _c, is_casino: _k, ...next } = base;
    expect(offerRowChanged(next, stored({ category: "other", is_casino: true }))).toBe(false);
  });
});

describe("planOfferWrites", () => {
  const rows = [base, { ...base, external_offer_id: "a2", title: "Other" }];
  it("skips unchanged rows, writes new and changed ones", () => {
    const existing = new Map([
      ["a1", stored()],
      ["a2", stored({ title: "Old title" })],
    ]);
    const plan = planOfferWrites(rows, existing, NOW);
    expect(plan.fullTouch).toBe(false);
    expect(plan.unchanged.map((r) => r.external_offer_id)).toEqual(["a1"]);
    expect(plan.toUpsert.map((r) => r.external_offer_id)).toEqual(["a2"]);
    const withNew = planOfferWrites([...rows, { ...base, external_offer_id: "a3" }], existing, NOW);
    expect(withNew.toUpsert.map((r) => r.external_offer_id)).toEqual(["a2", "a3"]);
  });
  it("nothing changed = nothing to upsert", () => {
    const existing = new Map([["a1", stored()], ["a2", stored({ title: "Other" })]]);
    expect(planOfferWrites(rows, existing, NOW).toUpsert).toEqual([]);
  });
  it("a row not seen for 6 h turns the refresh into a full touch (all rows written)", () => {
    const existing = new Map([["a1", stored()], ["a2", stored({ title: "Other", last_seen_at: stale })]]);
    const plan = planOfferWrites(rows, existing, NOW);
    expect(plan.fullTouch).toBe(true);
    expect(plan.toUpsert).toHaveLength(2);
    expect(plan.unchanged).toHaveLength(0);
  });
  it("a missing last_seen_at counts as old", () => {
    const existing = new Map([["a1", stored({ last_seen_at: null })]]);
    expect(planOfferWrites([base], existing, NOW).fullTouch).toBe(true);
  });
});

describe("stableHash + cache skip", () => {
  const list = [{ id: "1", title: "A", rewardAmount: 1, networkPayout: 1.25 }];
  it("same list (key order irrelevant) = same hash; any change = different hash", () => {
    expect(stableHash(list)).toBe(stableHash([{ networkPayout: 1.25, rewardAmount: 1, title: "A", id: "1" }]));
    expect(stableHash(list)).not.toBe(stableHash([{ ...list[0]!, rewardAmount: 2 }]));
    expect(stableHash(list)).not.toBe(stableHash([...list, { id: "2", title: "B", rewardAmount: 1, networkPayout: 1 }]));
    expect(stableHash([])).toBe(stableHash([]));
  });
});

describe("availabilityNeedsWrite", () => {
  const off = { firstSync: false, fullTouch: false, upsertedCount: 0, listChanged: false };
  it("skips when nothing changed", () => expect(availabilityNeedsWrite(off)).toBe(false));
  it.each([
    ["first sync", { firstSync: true }],
    ["full touch", { fullTouch: true }],
    ["upserted offers", { upsertedCount: 3 }],
    ["list changed", { listChanged: true }],
  ])("writes on %s", (_n, over) => expect(availabilityNeedsWrite({ ...off, ...over })).toBe(true));
});
