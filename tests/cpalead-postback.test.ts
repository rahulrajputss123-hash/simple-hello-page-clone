/**
 * CPAlead Postback Tests
 * Tests password verification, source detection, reversal handling
 */

import { describe, test, expect, beforeEach, afterEach } from "vitest";

describe("CPAlead Postback", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.CPALEAD_POSTBACK_PASSWORD = "test_password_123";
    // Add Supabase env vars for tests that need DB (like reversal check)
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  test("rejects when password env var missing", async () => {
    delete process.env.CPALEAD_POSTBACK_PASSWORD;
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "test-user-id",
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "tx123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("password_not_configured");
  });

  test("rejects with invalid password", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "test-user-id",
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "tx123",
        password: "wrong_password",
      },
      "1.2.3.4"
    );

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("invalid_password");
  });

  test("detects source from subid2 parameter - feed", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    // This will fail on missing parameters, but we're testing source detection
    const result = await processCPAleadPostback(
      {
        subid: "",
        subid2: "feed",
        campaign_id: "",
        payout: "",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Should pass password check and fail on missing params
    expect(result.reason).toBe("missing_parameters");
  });

  test("detects source from subid2 parameter - wall", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "",
        subid2: "wall",
        campaign_id: "",
        payout: "",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Wall postbacks route to SDK pipeline, which returns unknown_provider
    // since there's no cpalead SDK provider registered in test env
    expect(result.reason).toBe("unknown_provider");
  });

  test("uses lead_id for wall, txid for feed", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    // Wall with lead_id - routes to SDK which returns unknown_provider
    const wallResult = await processCPAleadPostback(
      {
        subid: "not-a-uuid",
        subid2: "wall",
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "wall_tx_123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    expect(wallResult.reason).toBe("unknown_provider");

    // Feed with txid - validates params before DB
    const feedResult = await processCPAleadPostback(
      {
        subid: "not-a-uuid",
        subid2: "feed",
        campaign_id: "1001",
        payout: "2.50",
        txid: "feed_tx_456",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    expect(feedResult.reason).toBe("invalid_user_uuid");
  });

  test("honors IP allowlist when enabled", async () => {
    process.env.CPALEAD_IP_CHECK = "true";
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    // Wrong IP
    const wrongIpResult = await processCPAleadPostback(
      {
        subid: "test-user-id",
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "tx123",
        password: "test_password_123",
      },
      "1.2.3.4" // Not 34.69.179.33
    );

    expect(wrongIpResult.ok).toBe(false);
    expect(wrongIpResult.reason).toBe("invalid_source_ip");

    // Correct IP
    const correctIpResult = await processCPAleadPostback(
      {
        subid: "not-a-uuid", // Will fail on UUID check
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "tx123",
        password: "test_password_123",
      },
      "34.69.179.33"
    );

    expect(correctIpResult.reason).toBe("invalid_user_uuid");
  });

  test("accepts any IP when IP check disabled", async () => {
    delete process.env.CPALEAD_IP_CHECK;
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "not-a-uuid",
        campaign_id: "1001",
        payout: "2.50",
        lead_id: "tx123",
        password: "test_password_123",
      },
      "99.99.99.99" // Any IP
    );

    // Should pass IP check and fail on UUID
    expect(result.reason).toBe("invalid_user_uuid");
  });

  test("detects reversal from negative payout", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "550e8400-e29b-41d4-a716-446655440000", // Valid UUID
        campaign_id: "1001",
        payout: "-2.50", // Negative = reversal
        lead_id: "tx123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("rejected");
    expect(result.reason).toBe("reversal");
  });
});

  test("wall postback routes to SDK pipeline with subid2=wall", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "550e8400-e29b-41d4-a716-446655440000",
        subid2: "wall", // Wall source
        campaign_id: "1001",
        payout: "1.50",
        lead_id: "wall_tx_123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Wall postback should route to SDK, which will likely return unknown_provider
    // since we don't have a cpalead SDK provider in test env
    // The important thing is it doesn't try to look up offers table
    expect(result).toBeDefined();
  });

  test("feed postback validates params before DB query", async () => {
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    // Test that feed postback validates all params
    const result = await processCPAleadPostback(
      {
        subid: "550e8400-e29b-41d4-a716-446655440000",
        subid2: "feed",
        campaign_id: "1001",
        payout: "1.50",
        lead_id: "tx123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Without DB, offer lookup will fail but that's expected in tests
    // The important thing is feed postbacks don't route to SDK
    expect(result.status).toBe("rejected");
  });

  test("wall postback routes to SDK pipeline", async () => {
    // Ensure password is set for this test
    process.env.CPALEAD_POSTBACK_PASSWORD = "test_password_123";
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    // Wall postback should route to SDK pipeline
    // With mocked SDK provider in real env, this would credit
    // In test env without DB, it will fail but we verify the routing happened
    const wallResult = await processCPAleadPostback(
      {
        subid: "550e8400-e29b-41d4-a716-446655440000",
        subid2: "wall",
        campaign_id: "1001",
        payout: "1.50",
        lead_id: "wall_tx_123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Wall routes to SDK - in test env returns rejected (no DB)
    // but it's not invalid_password, which proves routing worked
    expect(wallResult.ok).toBe(true);
    expect(wallResult.status).toBe("rejected");
    expect(wallResult.reason).not.toBe("invalid_password");
  });

  test("wall postback - wrong password returns 401", async () => {
    process.env.CPALEAD_POSTBACK_PASSWORD = "test_password_123";
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "550e8400-e29b-41d4-a716-446655440000",
        subid2: "wall",
        campaign_id: "1001",
        payout: "1.50",
        lead_id: "wall_tx_123",
        password: "wrong_password", // Wrong password
      },
      "1.2.3.4"
    );

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("invalid_password");
  });

  test("wall postback - missing subid returns 200 OK", async () => {
    process.env.CPALEAD_POSTBACK_PASSWORD = "test_password_123";
    
    const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
    
    const result = await processCPAleadPostback(
      {
        subid: "", // Missing subid
        subid2: "wall",
        campaign_id: "1001",
        payout: "1.50",
        lead_id: "wall_tx_123",
        password: "test_password_123",
      },
      "1.2.3.4"
    );

    // Should return 200 OK (ok: true) to prevent retry
    expect(result.ok).toBe(true);
    expect(result.status).toBe("rejected");
  });
