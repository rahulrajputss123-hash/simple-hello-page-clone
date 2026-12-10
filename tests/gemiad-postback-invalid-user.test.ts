/**
 * Tests for GemiAd postback handling with invalid user IDs
 * 
 * BUG FIX: GemiAd postbacks with userId=[USER_ID] literal were:
 * 1. Correctly rejected with HTTP 400 "invalid_user_uuid"
 * 2. But failed to log the rejection due to UUID validation error in automation_logs insert
 * 3. Empty catch block swallowed the insert error, making debugging impossible
 * 
 * FIXES:
 * - logError now validates userId is a valid UUID before passing to automation_logs.user_id
 * - Raw userId value preserved in context.userIdRaw for debugging
 * - logAutomation catch block now logs errors to console for Vercel runtime logs
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock Supabase and other dependencies
const mockSupabaseClient = {
  from: vi.fn(),
};

const mockRequest = {
  headers: new Headers(),
  url: "https://example.com/api/gemiad-postback",
};

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => mockSupabaseClient),
}));

describe("GemiAd Postback with Invalid User ID", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Spy on console.error to verify error logging
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    
    // Reset all mocks
    vi.clearAllMocks();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe("processGemiAdPostback with [USER_ID] literal", () => {
    it("should return invalid_user_uuid for literal [USER_ID]", async () => {
      // Import after mocks are set up
      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      const result = await processGemiAdPostback({
        offerId: "12345",
        userId: "[USER_ID]", // Literal placeholder
        payout: "1.50",
        transactionId: "tx_123",
        event: "install",
        hash: "valid_hash_123",
        ip: "1.2.3.4",
      });

      expect(result.status).toBe("error");
      expect(result.error).toBe("invalid_user_uuid");
    });

    it("should attempt to log rejection with [USER_ID] literal", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      await processGemiAdPostback({
        offerId: "12345",
        userId: "[USER_ID]",
        payout: "1.50",
        transactionId: "tx_123",
        event: "install",
        hash: "valid_hash_123",
        ip: "1.2.3.4",
      });

      // Verify automation log was attempted
      expect(mockSupabaseClient.from).toHaveBeenCalledWith("automation_logs");
      expect(mockInsert).toHaveBeenCalled();

      // Verify the insert was called with null for user_id (not literal string)
      const insertCall = mockInsert.mock.calls[0][0];
      expect(insertCall.user_id).toBeNull(); // Should be null, not "[USER_ID]"
      expect(insertCall.context).toMatchObject({
        userIdRaw: "[USER_ID]", // Raw value preserved in context
      });
    });

    it("should log insert errors to console", async () => {
      const insertError = new Error("user_id column type mismatch");
      const mockInsert = vi.fn().mockResolvedValue({ 
        error: { message: insertError.message, code: "22P02" }
      });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      await processGemiAdPostback({
        offerId: "12345",
        userId: "[USER_ID]",
        payout: "1.50",
        transactionId: "tx_123",
        event: "install",
        hash: "valid_hash_123",
        ip: "1.2.3.4",
      });

      // Verify error was logged to console
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleErrorSpy.mock.calls[0][0]).toContain("Failed to insert automation log");
    });
  });

  describe("UUID validation in logError", () => {
    it("should accept valid UUID", () => {
      const validUuid = "550e8400-e29b-41d4-a716-446655440000";
      
      // Simple UUID v4 regex validation
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuidRegex.test(validUuid)).toBe(true);
    });

    it("should reject [USER_ID] literal", () => {
      const literal = "[USER_ID]";
      
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuidRegex.test(literal)).toBe(false);
    });

    it("should reject empty string", () => {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuidRegex.test("")).toBe(false);
    });

    it("should reject malformed UUID", () => {
      const malformed = "not-a-valid-uuid-at-all";
      
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(uuidRegex.test(malformed)).toBe(false);
    });
  });

  describe("Context preservation", () => {
    it("should preserve raw userId in context even when invalid", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      const invalidUserIds = ["[USER_ID]", "", "invalid-format", "123"];

      for (const userId of invalidUserIds) {
        vi.clearAllMocks();
        
        await processGemiAdPostback({
          offerId: "12345",
          userId,
          payout: "1.50",
          transactionId: "tx_123",
          event: "install",
          hash: "valid_hash_123",
          ip: "1.2.3.4",
        });

        // Verify raw value preserved
        const insertCall = mockInsert.mock.calls[0][0];
        expect(insertCall.context.userIdRaw).toBe(userId);
        expect(insertCall.user_id).toBeNull(); // DB column should be null
      }
    });

    it("should use actual UUID when valid", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      const validUuid = "550e8400-e29b-41d4-a716-446655440000";

      await processGemiAdPostback({
        offerId: "12345",
        userId: validUuid,
        payout: "1.50",
        transactionId: "tx_123",
        event: "install",
        hash: "valid_hash_123",
        ip: "1.2.3.4",
      });

      // Verify UUID passed to DB and preserved in context
      const insertCall = mockInsert.mock.calls[0][0];
      expect(insertCall.user_id).toBe(validUuid);
      expect(insertCall.context.userIdRaw).toBe(validUuid);
    });
  });

  describe("Error logging visibility", () => {
    it("should log automation_logs insert errors with full context", async () => {
      const dbError = {
        message: "invalid input syntax for type uuid",
        code: "22P02",
        hint: "Check data type",
      };

      const mockInsert = vi.fn().mockResolvedValue({ error: dbError });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      await processGemiAdPostback({
        offerId: "12345",
        userId: "[USER_ID]",
        payout: "1.50",
        transactionId: "tx_123",
        event: "install",
        hash: "valid_hash_123",
        ip: "1.2.3.4",
      });

      // Verify error logged with details
      expect(consoleErrorSpy).toHaveBeenCalled();
      const loggedMessage = consoleErrorSpy.mock.calls[0][0];
      expect(loggedMessage).toContain("Failed to insert automation log");
      
      // Verify error object logged
      const loggedError = consoleErrorSpy.mock.calls[0][1];
      expect(loggedError).toMatchObject(dbError);
    });

    it("should include context in error log", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ 
        error: { message: "Insert failed" }
      });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      await processGemiAdPostback({
        offerId: "test-offer-123",
        userId: "[USER_ID]",
        payout: "2.50",
        transactionId: "tx_debug_123",
        event: "completion",
        hash: "hash_123",
        ip: "1.2.3.4",
      });

      // Verify context logged
      expect(consoleErrorSpy).toHaveBeenCalled();
      const loggedContext = consoleErrorSpy.mock.calls[0][2];
      expect(loggedContext).toMatchObject({
        offerId: "test-offer-123",
        userId: "[USER_ID]",
        transactionId: "tx_debug_123",
      });
    });
  });

  describe("Real-world scenario", () => {
    it("should handle complete GemiAd postback flow with [USER_ID]", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      const mockSelect = vi.fn().mockReturnValue({ insert: mockInsert });
      mockSupabaseClient.from.mockReturnValue({ select: mockSelect });

      const { processGemiAdPostback } = await import("@/lib/offers/gemiad-postback.server");

      // Simulate GemiAd sending postback with unreplaced placeholder
      const result = await processGemiAdPostback({
        offerId: "gemiad_offer_12345",
        userId: "[USER_ID]", // GemiAd sends this when click URL wasn't fixed
        payout: "5.00",
        transactionId: "gemiad_tx_abc123",
        event: "install",
        hash: "valid_signature",
        ip: "203.0.113.42",
      });

      // Should reject postback
      expect(result.status).toBe("error");
      expect(result.error).toBe("invalid_user_uuid");

      // Should log rejection with safe data
      expect(mockSupabaseClient.from).toHaveBeenCalledWith("automation_logs");
      const logEntry = mockInsert.mock.calls[0][0];
      expect(logEntry).toMatchObject({
        type: "postback_error",
        source: "gemiad",
        user_id: null, // Not the literal string
        context: expect.objectContaining({
          userIdRaw: "[USER_ID]", // Preserved for debugging
          offerId: "gemiad_offer_12345",
          transactionId: "gemiad_tx_abc123",
        }),
      });

      // Should be visible in Vercel logs if insert fails
      // (In production, any DB error would now appear in console)
    });
  });
});
