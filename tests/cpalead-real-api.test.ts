/**
 * CPAlead Real API Test
 * Tests actual API calls to verify credentials and integration
 */

import { describe, test, expect } from "vitest";
import { cpaLeadAdapter } from "@/lib/offers/adapters/cpalead.server";

describe("CPAlead Real API", () => {
  const mockProvider = {
    id: "cpalead-provider",
    name: "CPAlead",
    slug: "cpalead",
    provider_type: "cpa",
    enabled: true,
    sync_config: {
      exclude_gambling: true,
    },
    sync_status: "ok",
    sync_error: null,
    default_revenue_share: 0.8,
    last_synced_at: null,
    created_at: "2024-01-01",
    updated_at: "2024-01-01",
  };

  test("fetches real offers from CPAlead API", async () => {
    console.log("\n=== CPAlead Real API Test ===");
    console.log("Publisher ID:", process.env.CPALEAD_PUBLISHER_ID);
    
    const offers = await cpaLeadAdapter.fetchOffers(mockProvider);

    console.log("\nTotal offers fetched:", offers.length);
    
    if (offers.length > 0) {
      console.log("\nFirst 3 offers:");
      offers.slice(0, 3).forEach((offer, i) => {
        console.log(`\n${i + 1}. ${offer.title}`);
        console.log(`   ID: ${offer.externalOfferId}`);
        console.log(`   Payout: $${offer.networkPayout}`);
        console.log(`   Category: ${offer.category || "N/A"}`);
        console.log(`   Countries: ${offer.countries?.length ? offer.countries.join(", ") : "Worldwide"}`);
        console.log(`   Devices: ${offer.devices?.length ? offer.devices.join(", ") : "All"}`);
        console.log(`   Click URL: ${offer.clickUrl.substring(0, 80)}...`);
      });

      // Verify click URLs don't have placeholders
      offers.forEach(offer => {
        expect(offer.clickUrl).toBeTruthy();
        expect(offer.clickUrl).not.toContain("[USER_ID]");
        expect(offer.clickUrl).not.toContain("USER_ID_HERE");
      });

      // Check categories distribution
      const categories = offers.reduce((acc, offer) => {
        const cat = offer.category || "Uncategorized";
        acc[cat] = (acc[cat] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      console.log("\nCategories distribution:");
      Object.entries(categories).forEach(([cat, count]) => {
        console.log(`   ${cat}: ${count}`);
      });

      // Check gambling exclusion
      const gamblingKeywords = ["casino", "gambling", "betting", "poker"];
      const hasGambling = offers.some(offer => {
        const title = offer.title.toLowerCase();
        const desc = (offer.description || "").toLowerCase();
        return gamblingKeywords.some(kw => title.includes(kw) || desc.includes(kw));
      });

      console.log(`\nGambling offers excluded: ${!hasGambling ? "✓" : "✗"}`);
      expect(hasGambling).toBe(false);

      // Check required fields
      offers.forEach(offer => {
        expect(offer.externalOfferId).toBeTruthy();
        expect(offer.title).toBeTruthy();
        expect(offer.networkPayout).toBeGreaterThan(0);
        expect(offer.clickUrl).toBeTruthy();
      });

      console.log("\n✓ All offers have required fields");
    } else {
      console.log("\n⚠ No offers returned (might be account or API issue)");
    }

    expect(offers).toBeInstanceOf(Array);
  }, 30000); // 30 second timeout for real API

  test("filters offers by country", async () => {
    console.log("\n=== Country Filtering Test ===");
    
    const usOffers = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "US" });
    console.log(`US offers: ${usOffers.length}`);

    const inOffers = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "IN" });
    console.log(`IN offers: ${inOffers.length}`);

    // Verify country filtering
    if (usOffers.length > 0) {
      usOffers.forEach(offer => {
        const countries = offer.countries || [];
        if (countries.length > 0) {
          expect(countries.includes("US")).toBe(true);
        }
      });
      console.log("✓ US offers correctly filtered");
    }

    expect(usOffers).toBeInstanceOf(Array);
    expect(inOffers).toBeInstanceOf(Array);
  }, 30000);

  test("verifies click URL format", async () => {
    console.log("\n=== Click URL Format Test ===");
    
    const offers = await cpaLeadAdapter.fetchOffers(mockProvider);
    
    if (offers.length > 0) {
      const sampleOffer = offers[0]!;
      console.log("Sample click URL:", sampleOffer.clickUrl);

      // Should be a valid URL
      expect(() => new URL(sampleOffer.clickUrl)).not.toThrow();

      // Should NOT contain user placeholders (those are added at click time)
      expect(sampleOffer.clickUrl).not.toContain("[USER_ID]");
      expect(sampleOffer.clickUrl).not.toContain("USER_ID_HERE");
      expect(sampleOffer.clickUrl).not.toContain("{userId}");

      console.log("✓ Click URL format is correct");
    }
  }, 30000);
});
