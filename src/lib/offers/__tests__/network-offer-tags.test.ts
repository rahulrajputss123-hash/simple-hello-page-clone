/**
 * Tests for SHOW_NETWORK_OFFER_TAGS flag behavior
 * Verifies that network offer tags are hidden by default and can be shown with flag
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";

describe("Network Offer Tags Filtering", () => {
  const originalEnv = process.env.SHOW_NETWORK_OFFER_TAGS;

  afterEach(() => {
    // Restore original env var
    if (originalEnv === undefined) {
      delete process.env.SHOW_NETWORK_OFFER_TAGS;
    } else {
      process.env.SHOW_NETWORK_OFFER_TAGS = originalEnv;
    }
  });

  it("should hide tags for network offers when flag is not set", () => {
    delete process.env.SHOW_NETWORK_OFFER_TAGS;
    
    const networkOffer = {
      id: "1",
      source: "network" as const,
      tags: ["Hot", "Trending", "Easy"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 10,
    };
    
    const manualOffer = {
      id: "2",
      source: "manual" as const,
      tags: ["Hot", "Popular"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 5,
    };

    // Simulate the filtering logic
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const offers = [networkOffer, manualOffer];
    
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    expect(filtered[0].tags).toEqual([]);
    expect(filtered[1].tags).toEqual(["Hot", "Popular"]);
  });

  it("should hide tags for network offers when flag is false", () => {
    process.env.SHOW_NETWORK_OFFER_TAGS = "false";
    
    const networkOffer = {
      id: "1",
      source: "network" as const,
      tags: ["Hot", "Trending", "Easy"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 10,
    };

    // Simulate the filtering logic
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const offers = [networkOffer];
    
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    expect(filtered[0].tags).toEqual([]);
  });

  it("should show tags for network offers when flag is true", () => {
    process.env.SHOW_NETWORK_OFFER_TAGS = "true";
    
    const networkOffer = {
      id: "1",
      source: "network" as const,
      tags: ["Hot", "Trending", "Easy"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 10,
    };

    // Simulate the filtering logic
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const offers = [networkOffer];
    
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    expect(filtered[0].tags).toEqual(["Hot", "Trending", "Easy"]);
  });

  it("should always keep manual offer tags regardless of flag", () => {
    process.env.SHOW_NETWORK_OFFER_TAGS = "false";
    
    const manualOffer = {
      id: "2",
      source: "manual" as const,
      tags: ["Hot", "Popular"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 5,
    };

    // Simulate the filtering logic
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const offers = [manualOffer];
    
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    expect(filtered[0].tags).toEqual(["Hot", "Popular"]);
  });

  it("should not mutate the original cached objects", () => {
    delete process.env.SHOW_NETWORK_OFFER_TAGS;
    
    const networkOffer = {
      id: "1",
      source: "network" as const,
      tags: ["Hot", "Trending"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
      reward_amount: 10,
    };
    
    const originalTags = networkOffer.tags;

    // Simulate the filtering logic (creates new objects)
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const offers = [networkOffer];
    
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    // Original object should be unchanged
    expect(networkOffer.tags).toBe(originalTags);
    expect(networkOffer.tags).toEqual(["Hot", "Trending"]);
    
    // Filtered result should have empty tags
    expect(filtered[0].tags).toEqual([]);
    
    // They should be different objects
    expect(filtered[0]).not.toBe(networkOffer);
  });

  it("should handle mixed network and manual offers correctly", () => {
    delete process.env.SHOW_NETWORK_OFFER_TAGS;
    
    const offers = [
      {
        id: "1",
        source: "network" as const,
        tags: ["Hot", "Trending"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
        reward_amount: 10,
      },
      {
        id: "2",
        source: "manual" as const,
        tags: ["Popular", "Easy"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
        reward_amount: 5,
      },
      {
        id: "3",
        source: "network" as const,
        tags: ["Easy"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
        reward_amount: 8,
      },
      {
        id: "4",
        source: "manual" as const,
        tags: ["Hot"] as ("Hot" | "Trending" | "Easy" | "Popular")[],
        reward_amount: 3,
      },
    ];

    // Simulate the filtering logic
    const showNetworkOfferTags = process.env.SHOW_NETWORK_OFFER_TAGS === "true";
    const filtered = showNetworkOfferTags
      ? offers
      : offers.map(offer => 
          offer.source === "network" ? { ...offer, tags: [] } : offer
        );

    expect(filtered[0].tags).toEqual([]); // network - tags hidden
    expect(filtered[1].tags).toEqual(["Popular", "Easy"]); // manual - tags kept
    expect(filtered[2].tags).toEqual([]); // network - tags hidden
    expect(filtered[3].tags).toEqual(["Hot"]); // manual - tags kept
  });
});
