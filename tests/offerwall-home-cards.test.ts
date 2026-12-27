import { describe, it, expect } from "vitest";
import {
  OFFERWALL_HOME_CARDS_CHOICES,
  OFFERWALL_HOME_CARDS_DEFAULT,
  normalizeOfferwallHomeCards,
} from "@/lib/sdk-offerwall/home-cards";

describe("offerwall home card count setting", () => {
  it("reads numbers, numeric strings and {count}", () => {
    expect(normalizeOfferwallHomeCards(4)).toBe(4);
    expect(normalizeOfferwallHomeCards(8)).toBe(8);
    expect(normalizeOfferwallHomeCards("6")).toBe(6);
    expect(normalizeOfferwallHomeCards({ count: 8 })).toBe(8);
  });
  it("falls back to the default (6) for a missing or invalid value", () => {
    for (const bad of [null, undefined, "", "abc", 0, -3, 2.5, 99, NaN, [], {}, { count: "x" }]) {
      expect(normalizeOfferwallHomeCards(bad)).toBe(OFFERWALL_HOME_CARDS_DEFAULT);
    }
    expect(OFFERWALL_HOME_CARDS_DEFAULT).toBe(6);
  });
  it("admin choices are 4, 6 and 8", () => {
    expect([...OFFERWALL_HOME_CARDS_CHOICES]).toEqual([4, 6, 8]);
    for (const n of OFFERWALL_HOME_CARDS_CHOICES) expect(normalizeOfferwallHomeCards(n)).toBe(n);
  });
});
