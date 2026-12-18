/**
 * CPAlead Feed Adapter Tests
 * Tests the feed adapter parsing, country filtering, gambling exclusion
 */

import { describe, test, expect, beforeEach } from "vitest";
import { cpaLeadAdapter } from "@/lib/offers/adapters/cpalead.server";

describe("CPAlead Feed Adapter", () => {
  const mockProvider = {
    id: "test-provider-id",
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

  beforeEach(() => {
    // Set mock env var
    process.env.CPALEAD_PUBLISHER_ID = "12345";
  });

  test("validates config - missing publisher ID", () => {
    delete process.env.CPALEAD_PUBLISHER_ID;
    const error = cpaLeadAdapter.validateConfig({});
    expect(error).toBe("CPALEAD_PUBLISHER_ID environment variable is not configured.");
  });

  test("validates config - publisher ID present", () => {
    process.env.CPALEAD_PUBLISHER_ID = "12345";
    const error = cpaLeadAdapter.validateConfig({});
    expect(error).toBeNull();
  });

  test("adapter has correct metadata", () => {
    expect(cpaLeadAdapter.slug).toBe("cpalead");
    expect(cpaLeadAdapter.providerType).toBe("cpa");
  });

  test("builds correct API URL", async () => {
    // Mock fetch to capture the URL
    let capturedUrl = "";
    const mockFetch = async (url: string | URL) => {
      capturedUrl = url.toString();
      return new Response(JSON.stringify({ status: "success", number_offers: 0, offers: [] }), { status: 200 });
    };
    global.fetch = mockFetch as typeof fetch;

    try {
      await cpaLeadAdapter.fetchOffers(mockProvider);
    } catch {
      // Expected to throw "no offers"
    }

    expect(capturedUrl).toContain("https://www.cpalead.com/api/offers");
    expect(capturedUrl).toContain("id=12345");
    expect(capturedUrl).toContain("type=cpa%2Ccpi%2Ccpe");
  });

  test("parses valid offer response", async () => {
    const mockResponse = {
      status: "success",
      number_offers: 1,
      offers: [
        {
          id: 1001,
          title: "Test App Install",
          description: "<p>Install and open the app</p>",
          amount: 2.50,
          countries: ["US", "CA"],
          device: "mobile",
          creatives: { url: "https://example.com/icon.png" },
          link: "https://example.com/click?offer=1001",
          category: "App Install",
        },
      ],
    };

    const mockFetch = async () => {
      return new Response(JSON.stringify(mockResponse), { status: 200 });
    };
    global.fetch = mockFetch as typeof fetch;

    const offers = await cpaLeadAdapter.fetchOffers(mockProvider);

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      externalOfferId: "1001",
      title: "Test App Install",
      description: "Install and open the app",
      networkPayout: 2.5,
      countries: ["US", "CA"],
      devices: ["android", "ios"], // "mobile" normalizes to both
      category: "App Install",
    });
  });

  test("excludes gambling offers when configured", async () => {
    const mockResponse = {
      status: "success",
      number_offers: 2,
      offers: [
        {
          id: 2001,
          title: "Casino Game",
          description: "Play slots",
          amount: 5.00,
          link: "https://example.com/click?offer=2001",
          category: "Casino",
        },
        {
          id: 2002,
          title: "Survey App",
          description: "Take surveys",
          amount: 1.50,
          link: "https://example.com/click?offer=2002",
          category: "Survey",
        },
      ],
    };

    const mockFetch = async () => {
      return new Response(JSON.stringify(mockResponse), { status: 200 });
    };
    global.fetch = mockFetch as typeof fetch;

    const offers = await cpaLeadAdapter.fetchOffers(mockProvider);

    expect(offers).toHaveLength(1);
    expect(offers[0]?.externalOfferId).toBe("2002");
    expect(offers[0]?.category).toBe("Survey");
  });

  test("filters by country when context provided", async () => {
    const mockResponse = {
      status: "success",
      number_offers: 2,
      offers: [
        {
          id: 3001,
          title: "US Only",
          amount: 2.00,
          countries: ["US"],
          link: "https://example.com/click",
        },
        {
          id: 3002,
          title: "Canada Only",
          amount: 2.00,
          countries: ["CA"],
          link: "https://example.com/click",
        },
      ],
    };

    const mockFetch = async () => {
      return new Response(JSON.stringify(mockResponse), { status: 200 });
    };
    global.fetch = mockFetch as typeof fetch;

    const offers = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "US" });

    expect(offers).toHaveLength(1);
    expect(offers[0]?.externalOfferId).toBe("3001");
  });

  test("handles empty countries (worldwide)", async () => {
    const mockResponse = {
      status: "success",
      number_offers: 1,
      offers: [
        {
          id: 4001,
          title: "Worldwide Offer",
          amount: 1.00,
          countries: [],
          link: "https://example.com/click",
        },
      ],
    };

    const mockFetch = async () => {
      return new Response(JSON.stringify(mockResponse), { status: 200 });
    };
    global.fetch = mockFetch as typeof fetch;

    const offersWithCountry = await cpaLeadAdapter.fetchOffers(mockProvider, { country: "IN" });
    expect(offersWithCountry).toHaveLength(1);

    const offersNoCountry = await cpaLeadAdapter.fetchOffers(mockProvider);
    expect(offersNoCountry).toHaveLength(1);
  });
});
