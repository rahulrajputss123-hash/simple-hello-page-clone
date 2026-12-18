/**
 * CPAlead Click URL Tests
 * Tests that subid and subid2=feed are appended correctly
 */

import { describe, test, expect } from "vitest";
import { appendAffSub4 } from "@/lib/offers/click-url";

describe("CPAlead Click URL", () => {
  const userId = "550e8400-e29b-41d4-a716-446655440000";

  test("appends subid and subid2=feed to CPAlead URLs", () => {
    const url = "https://example.com/offer?campaign_id=1001";
    const result = appendAffSub4(url, "cpalead", userId);

    expect(result).toContain("subid=550e8400-e29b-41d4-a716-446655440000");
    expect(result).toContain("subid2=feed");
    expect(result).toContain("campaign_id=1001");
  });

  test("handles URL with existing query params", () => {
    const url = "https://example.com/offer?campaign_id=1001&foo=bar";
    const result = appendAffSub4(url, "cpalead", userId);

    expect(result).toBe(
      "https://example.com/offer?campaign_id=1001&foo=bar&subid=550e8400-e29b-41d4-a716-446655440000&subid2=feed"
    );
  });

  test("handles URL without query params", () => {
    const url = "https://example.com/offer";
    const result = appendAffSub4(url, "cpalead", userId);

    expect(result).toBe(
      "https://example.com/offer?subid=550e8400-e29b-41d4-a716-446655440000&subid2=feed"
    );
  });

  test("returns null for null URL", () => {
    const result = appendAffSub4(null, "cpalead", userId);
    expect(result).toBeNull();
  });

  test("returns URL unchanged if no userId", () => {
    const url = "https://example.com/offer?campaign_id=1001";
    const result = appendAffSub4(url, "cpalead", null);

    expect(result).toBe(url);
  });

  test("returns null for quest tokens", () => {
    const url = "https://example.com/offer";
    const result = appendAffSub4(url, "cpalead", "q_quest_token_123");

    expect(result).toBeNull();
  });

  test("returns null for survey task tokens", () => {
    const url = "https://example.com/offer";
    const result = appendAffSub4(url, "cpalead", "st_survey_token_456");

    expect(result).toBeNull();
  });

  test("handles malformed URLs with fallback", () => {
    const url = "not-a-valid-url";
    const result = appendAffSub4(url, "cpalead", userId);

    // Should fallback to string concatenation
    expect(result).toContain("subid=550e8400-e29b-41d4-a716-446655440000");
    expect(result).toContain("subid2=feed");
  });

  test("does not affect other provider URLs", () => {
    const url = "https://example.com/offer";
    
    const toroxResult = appendAffSub4(url, "torox", userId);
    expect(toroxResult).toBe(url); // Torox has special handling
    
    const gemiadResult = appendAffSub4(url, "gemiad", userId);
    expect(gemiadResult).toBe(url); // GemiAd uses [USER_ID] placeholder
    
    const ogadsResult = appendAffSub4(url, "ogads", userId);
    expect(ogadsResult).toContain("aff_sub4="); // OGAds uses aff_sub4
  });
});
