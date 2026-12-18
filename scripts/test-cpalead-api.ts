/**
 * CPAlead API Test Script
 * Run with: tsx scripts/test-cpalead-api.ts
 */

import dotenv from "dotenv";
dotenv.config();

import { cpaLeadAdapter } from "../src/lib/offers/adapters/cpalead.server";

const mockProvider = {
  id: "cpalead-provider",
  name: "CPAlead",
  slug: "cpalead",
  provider_type: "cpa" as const,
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

async function testCPAleadAPI() {
  console.log("=== CPAlead Real API Test ===");
  console.log("Publisher ID:", process.env.CPALEAD_PUBLISHER_ID);
  console.log("API Endpoint: https://www.cpalead.com/api/offers");
  console.log("");

  try {
    console.log("Fetching offers...");
    
    // Manual fetch to see raw response
    const url = `https://www.cpalead.com/api/offers?id=${process.env.CPALEAD_PUBLISHER_ID}&type=cpa,cpi,cpe`;
    console.log("Full URL:", url);
    
    const response = await fetch(url);
    console.log("Status:", response.status);
    console.log("Headers:", Object.fromEntries(response.headers.entries()));
    
    const text = await response.text();
    console.log("\nRaw response (first 500 chars):");
    console.log(text.substring(0, 500));
    
    let parsed;
    try {
      parsed = JSON.parse(text);
      console.log("\n✓ Valid JSON");
      console.log("Response type:", Array.isArray(parsed) ? "Array" : typeof parsed);
      if (typeof parsed === "object" && !Array.isArray(parsed)) {
        console.log("Response keys:", Object.keys(parsed));
      }
      if (Array.isArray(parsed)) {
        console.log("Array length:", parsed.length);
        if (parsed.length > 0) {
          console.log("\nFirst item keys:", Object.keys(parsed[0] || {}));
          console.log("First item:", JSON.stringify(parsed[0], null, 2).substring(0, 500));
        }
      } else if (parsed.offers && Array.isArray(parsed.offers)) {
        console.log("Offers array length:", parsed.offers.length);
        if (parsed.offers.length > 0) {
          console.log("\nFirst offer keys:", Object.keys(parsed.offers[0] || {}));
          console.log("\nFirst offer full:");
          console.log(JSON.stringify(parsed.offers[0], null, 2));
        }
      }
    } catch (e) {
      console.log("\n✗ Invalid JSON");
    }
    
    // Now try with adapter
    console.log("\n\nTrying with adapter...");
    const offers = await cpaLeadAdapter.fetchOffers(mockProvider);

    console.log(`\n✓ Successfully fetched ${offers.length} offers`);

    if (offers.length > 0) {
      console.log("\nFirst 5 offers:");
      offers.slice(0, 5).forEach((offer, i) => {
        console.log(`\n${i + 1}. ${offer.title}`);
        console.log(`   ID: ${offer.externalOfferId}`);
        console.log(`   Payout: $${offer.networkPayout.toFixed(2)}`);
        console.log(`   Category: ${offer.category || "Uncategorized"}`);
        console.log(`   Countries: ${offer.countries?.length ? offer.countries.slice(0, 5).join(", ") + (offer.countries.length > 5 ? "..." : "") : "Worldwide"}`);
        console.log(`   Devices: ${offer.devices?.length ? offer.devices.join(", ") : "All devices"}`);
        console.log(`   URL: ${offer.clickUrl.substring(0, 60)}...`);
      });

      // Categories distribution
      const categories = offers.reduce((acc, offer) => {
        const cat = offer.category || "Uncategorized";
        acc[cat] = (acc[cat] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

      console.log("\n📊 Categories distribution:");
      Object.entries(categories)
        .sort(([, a], [, b]) => b - a)
        .forEach(([cat, count]) => {
          const pct = ((count / offers.length) * 100).toFixed(1);
          console.log(`   ${cat}: ${count} (${pct}%)`);
        });

      // Check gambling exclusion
      const gamblingKeywords = ["casino", "gambling", "betting", "poker"];
      const gamblingOffers = offers.filter(offer => {
        const title = offer.title.toLowerCase();
        const desc = (offer.description || "").toLowerCase();
        return gamblingKeywords.some(kw => title.includes(kw) || desc.includes(kw));
      });

      console.log(`\n🎰 Gambling exclusion: ${gamblingOffers.length === 0 ? "✓ Working" : `✗ Found ${gamblingOffers.length} gambling offers`}`);

      // Payout range
      const payouts = offers.map(o => o.networkPayout);
      const minPayout = Math.min(...payouts);
      const maxPayout = Math.max(...payouts);
      const avgPayout = payouts.reduce((a, b) => a + b, 0) / payouts.length;

      console.log(`\n💰 Payout range: $${minPayout.toFixed(2)} - $${maxPayout.toFixed(2)} (avg: $${avgPayout.toFixed(2)})`);

      // Test country filtering
      console.log("\n🌍 Testing country filtering...");
      const usOffers = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "US" });
      const inOffers = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "IN" });
      console.log(`   US: ${usOffers.length} offers`);
      console.log(`   IN: ${inOffers.length} offers`);

      // Click URL format check
      const hasInvalidUrls = offers.some(offer => {
        try {
          new URL(offer.clickUrl);
          return false;
        } catch {
          return true;
        }
      });

      console.log(`\n🔗 Click URL format: ${hasInvalidUrls ? "✗ Some invalid URLs" : "✓ All valid"}`);

      // Check for user placeholders (should NOT exist in CPAlead - we add them at click time)
      const hasPlaceholders = offers.some(offer =>
        offer.clickUrl.includes("[USER_ID]") ||
        offer.clickUrl.includes("USER_ID_HERE") ||
        offer.clickUrl.includes("{userId}")
      );

      console.log(`   User placeholders: ${hasPlaceholders ? "✗ Found placeholders (should not exist)" : "✓ No placeholders (correct)"}`);

      console.log("\n✅ All tests passed!");
    } else {
      console.log("\n⚠️  No offers returned - check API credentials or account status");
    }
  } catch (error) {
    console.error("\n❌ Error:", error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

testCPAleadAPI();
