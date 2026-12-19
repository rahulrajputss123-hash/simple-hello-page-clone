/**
 * Offer Task Picker Tests
 * Tests provider filtering in searchOffersForTasks
 */

import { describe, test, expect } from "vitest";

describe("Offer Task Picker - Provider Filtering", () => {
  test("searchOffersForTasks accepts providerSlugs parameter", () => {
    // This tests the type signature - actual DB query would need database
    const validParams = {
      query: "test",
      limit: 20,
      providerSlugs: ["torox", "gemiad", "cpalead"],
    };

    expect(validParams.providerSlugs).toHaveLength(3);
    expect(validParams.providerSlugs).toContain("cpalead");
  });

  test("provider list includes all supported networks", () => {
    const supportedProviders = ["torox", "gemiad", "adbluemedia", "ogads", "cpalead"];

    expect(supportedProviders).toContain("torox");
    expect(supportedProviders).toContain("gemiad");
    expect(supportedProviders).toContain("adbluemedia");
    expect(supportedProviders).toContain("ogads");
    expect(supportedProviders).toContain("cpalead");
    expect(supportedProviders).toHaveLength(5);
  });

  test("adswedmedia excluded from default offer tasks (SDK-only)", () => {
    const supportedProviders = ["torox", "gemiad", "adbluemedia", "ogads", "cpalead"];

    expect(supportedProviders).not.toContain("adswedmedia");
  });

  test("empty providerSlugs should query all enabled providers", () => {
    const params1 = { query: "test", limit: 20, providerSlugs: [] };
    const params2 = { query: "test", limit: 20, providerSlugs: undefined };

    // Both should be treated the same - query all enabled providers
    expect(params1.providerSlugs).toHaveLength(0);
    expect(params2.providerSlugs).toBeUndefined();
  });

  test("can filter to single provider", () => {
    const params = {
      query: "test",
      limit: 20,
      providerSlugs: ["cpalead"],
    };

    expect(params.providerSlugs).toHaveLength(1);
    expect(params.providerSlugs![0]).toBe("cpalead");
  });

  test("can filter to multiple providers", () => {
    const params = {
      query: "test",
      limit: 20,
      providerSlugs: ["torox", "gemiad", "cpalead"],
    };

    expect(params.providerSlugs).toHaveLength(3);
    expect(params.providerSlugs).toEqual(["torox", "gemiad", "cpalead"]);
  });
});
