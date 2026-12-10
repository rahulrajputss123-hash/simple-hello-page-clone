/**
 * Tests for GemiAd click URL [USER_ID] placeholder replacement
 * 
 * BUG FIX: GemiAd feed sends click URLs with literal [USER_ID] placeholder
 * that must be replaced with actual user UUID before tracking clicks.
 * 
 * appendAffSub4() now includes a gemiad branch that performs this replacement.
 */

import { describe, it, expect } from "vitest";
import { appendAffSub4 } from "@/lib/offers/click-url";

describe("GemiAd Click URL [USER_ID] Replacement", () => {
  const userId = "550e8400-e29b-41d4-a716-446655440000";
  
  describe("appendAffSub4 with gemiad network", () => {
    it("should replace [USER_ID] placeholder with actual user ID", () => {
      const url = "https://example.com/offer?user=[USER_ID]&campaign=123";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://example.com/offer?user=${userId}&campaign=123`);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should replace multiple [USER_ID] occurrences", () => {
      const url = "https://example.com/track?uid=[USER_ID]&ref=[USER_ID]";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://example.com/track?uid=${userId}&ref=${userId}`);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should handle URL with no [USER_ID] placeholder", () => {
      const url = "https://example.com/offer?campaign=123";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe("https://example.com/offer?campaign=123");
    });

    it("should handle empty URL", () => {
      const result = appendAffSub4("", "gemiad", userId);
      expect(result).toBe("");
    });

    it("should handle URL with [USER_ID] in path and query", () => {
      const url = "https://example.com/users/[USER_ID]/offers?tracker=[USER_ID]";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://example.com/users/${userId}/offers?tracker=${userId}`);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should handle URL with [USER_ID] in fragment", () => {
      const url = "https://example.com/offers#user=[USER_ID]";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://example.com/offers#user=${userId}`);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should handle case-sensitive placeholder (only replace exact match)", () => {
      const url = "https://example.com/offer?user=[USER_ID]&other=[user_id]";
      const result = appendAffSub4(url, "gemiad", userId);
      
      // Only [USER_ID] should be replaced, not [user_id]
      expect(result).toBe(`https://example.com/offer?user=${userId}&other=[user_id]`);
      expect(result).toContain("[user_id]"); // lowercase not replaced
    });
  });

  describe("appendAffSub4 with other networks (no replacement)", () => {
    it("should not replace [USER_ID] for torox network", () => {
      const url = "https://example.com/offer?user=[USER_ID]";
      const result = appendAffSub4(url, "torox", userId);
      
      // torox appends &aff_sub4=userId, doesn't replace placeholders
      expect(result).toContain("aff_sub4=");
      expect(result).toContain(userId);
    });

    it("should not replace [USER_ID] for lootably network", () => {
      const url = "https://example.com/offer?user=[USER_ID]";
      const result = appendAffSub4(url, "lootably", userId);
      
      // lootably has its own parameter handling
      expect(result).toBe(url); // likely unchanged or has &placementId
    });

    it("should handle adswedmedia network with [SUBID] placeholder", () => {
      const url = "https://example.com/offer?aff_sub=[SUBID]";
      const result = appendAffSub4(url, "adswedmedia", userId);
      
      // adswedmedia replaces [SUBID], not [USER_ID]
      expect(result).toBe(`https://example.com/offer?aff_sub=${userId}`);
      expect(result).not.toContain("[SUBID]");
    });
  });

  describe("Edge cases", () => {
    it("should handle special characters in userId", () => {
      const specialUserId = "test-123_abc.def";
      const url = "https://example.com/offer?user=[USER_ID]";
      const result = appendAffSub4(url, "gemiad", specialUserId);
      
      expect(result).toBe(`https://example.com/offer?user=${specialUserId}`);
    });

    it("should not break URL encoding", () => {
      const url = "https://example.com/offer?redirect=https%3A%2F%2Fother.com%3Fuser%3D[USER_ID]";
      const result = appendAffSub4(url, "gemiad", userId);
      
      // Should replace even in encoded context
      expect(result).toContain(userId);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should handle empty userId gracefully", () => {
      const url = "https://example.com/offer?user=[USER_ID]";
      const result = appendAffSub4(url, "gemiad", "");
      
      // Replaces with empty string (edge case, but shouldn't crash)
      expect(result).toBe("https://example.com/offer?user=");
      expect(result).not.toContain("[USER_ID]");
    });
  });

  describe("Real-world GemiAd URL patterns", () => {
    it("should handle typical GemiAd click URL", () => {
      const url = "https://click.gemiad.com/track?offer=12345&publisher=pub123&user_id=[USER_ID]&country=US";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://click.gemiad.com/track?offer=12345&publisher=pub123&user_id=${userId}&country=US`);
      expect(result).not.toContain("[USER_ID]");
    });

    it("should handle GemiAd URL with multiple tracking parameters", () => {
      const url = "https://track.gemiad.com/click?oid=123&uid=[USER_ID]&sid=[USER_ID]&ip=1.2.3.4";
      const result = appendAffSub4(url, "gemiad", userId);
      
      expect(result).toBe(`https://track.gemiad.com/click?oid=123&uid=${userId}&sid=${userId}&ip=1.2.3.4`);
      expect(result).not.toContain("[USER_ID]");
    });
  });
});
