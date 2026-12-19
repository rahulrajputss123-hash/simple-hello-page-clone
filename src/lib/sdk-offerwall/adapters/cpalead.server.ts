// CPAlead — S2S postback adapter for the web_sdk offerwall (iframe/webview).
//
// Password: verified via ?password={CPALEAD_POSTBACK_PASSWORD} query parameter
// CPAlead uses a simple password-based auth (constant-time comparison)
// NEVER runs unauthenticated - rejects if password env var is not configured
//
// Query parameter names: CPAlead sends {SUBID}, {CAMPAIGN_ID}, {LEAD_ID}, etc. as macros
//
// `payout` is USD-denominated, so currency_per_usd on the provider row must be 1.
// convertSdkCurrency() then applies reward_multiplier (0.8) for the user's 80% share.
//
// payout < 0 -> zero reward, wallet left untouched (reversal handling)
//
// Provider config: postback_auth_mode = "none" (password check happens in adapter,
// not in generic verifyCaller since it's not IP-based or HMAC-based)

import type { SdkOfferwallAdapter } from "../types";
import { field, numericField } from "./_shared.server";
import { timingSafeEqual } from "crypto";

/**
 * Constant-time string comparison to prevent timing attacks.
 */
function secureEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Case-insensitive field lookup (CPAlead macros may vary in casing).
 */
function fieldCaseInsensitive(payload: Record<string, unknown>, key: string): string {
  // Try exact match first
  const exactValue = payload[key];
  if (exactValue !== null && exactValue !== undefined) {
    return String(exactValue).trim();
  }

  // Try case-insensitive match
  const lowerKey = key.toLowerCase();
  for (const [k, v] of Object.entries(payload)) {
    if (k.toLowerCase() === lowerKey && v !== null && v !== undefined) {
      return String(v).trim();
    }
  }

  return "";
}

/**
 * Case-insensitive numeric field lookup.
 */
function numericFieldCaseInsensitive(payload: Record<string, unknown>, key: string): number {
  const parsed = Number.parseFloat(fieldCaseInsensitive(payload, key));
  return Number.isFinite(parsed) ? parsed : 0;
}

export const cpaLeadSdkAdapter: SdkOfferwallAdapter = {
  slug: "cpalead",
  integrationType: "web_sdk",

  parsePostback: (provider, payload) => {
    // Password check - NEVER run unauthenticated
    const wallPassword = process.env["CPALEAD_POSTBACK_PASSWORD"];
    const providedPassword = fieldCaseInsensitive(payload, "password");
    
    // If password is not configured, reject immediately (empty txId)
    if (!wallPassword || wallPassword.length === 0) {
      return {
        providerTransactionId: "",
        providerUserRef: "",
        providerOfferId: undefined,
        currencyAmount: 0,
        raw: payload,
      };
    }
    
    // Constant-time comparison to prevent timing attacks
    const validPassword = secureEquals(wallPassword, providedPassword);
    
    // Read query parameters case-insensitively
    const userId = fieldCaseInsensitive(payload, "subid");
    const campaignId = fieldCaseInsensitive(payload, "campaign_id");
    const leadId = fieldCaseInsensitive(payload, "lead_id");
    const payout = numericFieldCaseInsensitive(payload, "payout");

    // Reversal: payout < 0
    const isReversal = payout < 0;
    const shouldCredit = validPassword && !isReversal && payout > 0;

    return {
      // Empty on invalid password -> generic pipeline rejects it, nothing is credited.
      // Kept for reversal so the conversion is still recorded and deduplicated
      // against the eventual follow-up postback.
      providerTransactionId: validPassword ? leadId : "",
      providerUserRef: userId,
      providerOfferId: campaignId || undefined,
      // payout is already USD; currency_per_usd = 1 on the provider row keeps
      // convertSdkCurrency's division a no-op, and reward_multiplier = 0.8 gives
      // the user their 80% share. Reversals fall through to 0 here because
      // `shouldCredit` is false for them.
      currencyAmount: shouldCredit ? payout : 0,
      raw: payload,
    };
  },
};

export default cpaLeadSdkAdapter;
