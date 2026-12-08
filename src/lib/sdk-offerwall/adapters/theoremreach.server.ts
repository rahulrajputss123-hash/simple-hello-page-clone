// TheoremReach — S2S postback adapter for the web_sdk single-link offerwall.
//
// Callback parameters:
// - user_id: Your user identifier
// - tx_id: Transaction ID (unique identifier for this conversion)
// - reward: Amount in app currency (NOT used for crediting)
// - currency: USD amount paid for this transaction (used for crediting)
// - reversal: "true" if this is a chargeback/reversal
// - debug: "true" for dashboard test button (verify hash, return 200, credit nothing)
// - screenout: "true" if user screened out (ignore)
// - profiler: "true" for profiler completion (treat as regular survey)
// - offer_id: Survey ID
// - offer_name: Survey name
// - ip: User's IP address
// - hash: Security signature
//
// Hash calculation:
// hash = base64url(HMAC-SHA1(secret_key, full callback URL without &hash=))
// The URL is the public URL TheoremReach called (e.g. https://cashgpt.in/api/public/offerwall/theoremreach?...)
// Base64url: replace + with -, / with _, remove =
//
// Response: Return plain "200 OK" for success/duplicate (stops TheoremReach retries)
//
// Provider config:
// - postback_auth_mode = "signature"
// - currency_per_usd = 1 (currency field is already in USD)
// - reward_multiplier = 0.8 (80% to user, 20% platform fee)

import type { SdkOfferwallAdapter } from "../types";
import { field, providerSecret, secureEquals } from "./_shared.server";
import { createHmac } from "crypto";

export const theoremreachSdkAdapter: SdkOfferwallAdapter = {
  slug: "theoremreach",
  integrationType: "web_sdk",

  parsePostback: (provider, payload, context) => {
    const secret = providerSecret(provider);
    const userId = field(payload, "user_id");
    const txId = field(payload, "tx_id");
    const currencyUsd = field(payload, "currency");
    const providedHash = field(payload, "hash");
    const reversal = field(payload, "reversal") === "true" || field(payload, "reversal") === true;
    const debug = field(payload, "debug") === "true" || field(payload, "debug") === true;
    // TheoremReach sends screenout as "1" (screened out) or "2" (quality terminate), not "true"
    const screenout = field(payload, "screenout") === "1" || field(payload, "screenout") === 1 || field(payload, "screenout") === "2" || field(payload, "screenout") === 2;
    // Profiler completions (profiler=1 or "1") should be treated as regular surveys, so we DON'T filter them out

    // Reconstruct the callback URL that TheoremReach signed
    // Format: https://cashgpt.in/api/public/offerwall/theoremreach?param1=val1&param2=val2 (excluding &hash=)
    const publicBaseUrl = process.env.PUBLIC_BASE_URL || "https://cashgpt.in";
    const path = "/api/public/offerwall/theoremreach";
    
    // Build query string from payload in original order (excluding hash)
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(payload)) {
      if (key !== "hash" && key !== "src") { // src is added by our router
        params.append(key, String(value));
      }
    }
    
    const urlToVerify = `${publicBaseUrl}${path}?${params.toString()}`;
    
    // Calculate expected hash: base64url(HMAC-SHA1(secret, URL))
    const expectedHashBuffer = createHmac("sha1", secret)
      .update(urlToVerify)
      .digest();
    
    const expectedHash = expectedHashBuffer
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");

    const validSignature = secureEquals(expectedHash, providedHash);

    // If hash is invalid, reject immediately (empty txId signals invalid)
    if (!validSignature) {
      return {
        providerTransactionId: "",
        providerUserRef: userId,
        providerOfferId: field(payload, "offer_id") || undefined,
        currencyAmount: 0,
        raw: payload,
      };
    }

    // Debug mode: hash is valid, return testOnly flag (no user lookup, no credit)
    if (debug) {
      return {
        providerTransactionId: txId,
        providerUserRef: userId,
        providerOfferId: field(payload, "offer_id") || undefined,
        currencyAmount: 0,
        testOnly: true,
        raw: payload,
      };
    }

    // Screenout: no credit
    if (screenout) {
      return {
        providerTransactionId: "",
        providerUserRef: userId,
        providerOfferId: field(payload, "offer_id") || undefined,
        currencyAmount: 0,
        raw: payload,
      };
    }

    // Reversal: pass through with transaction ID so survey tasks can handle it
    // (For normal wallet credit, this will be rejected by empty currencyAmount)
    if (reversal) {
      return {
        providerTransactionId: txId,
        providerUserRef: userId,
        providerOfferId: field(payload, "offer_id") || undefined,
        currencyAmount: 0,
        raw: payload,
      };
    }

    // Valid completion: use currency (USD amount), not reward
    return {
      providerTransactionId: txId,
      providerUserRef: userId,
      providerOfferId: field(payload, "offer_id") || undefined,
      currencyAmount: Number(currencyUsd || 0),
      raw: payload,
    };
  },
};

export default theoremreachSdkAdapter;
