// RapidoReach: hosted survey wall (web iframe URL) + legacy server-to-server reward callback.
//
// Callback (GET) fields used (docs.rapidoreach.com/docs/v2/sdk/callbacks):
//   transactionId   unique id (dedupe key)
//   endUserId       OUR user id, exactly as embedded in the wall UID
//   status / cmd    C complete | F screenout | P overquota | R reversal
//   amt             publisher amount in USD (this is what we credit; currencyAmt is NOT used)
//   offerHash       md5(transactionId + AppKey)      lowercase hex
//   txnHash         md5(transactionId + AppSecret)   lowercase hex
//   test=1          dashboard test; the transaction id is prefixed "TEST-". Never credited.
//
// The legacy hashes cover only the transaction id, NOT the amount, so every callback must ALSO pass:
//   1. caller IP is in provider.postback_ip_allowlist (the 6 official RapidoReach IPs), and
//   2. ?token= equals RAPIDOREACH_CALLBACK_TOKEN (a secret we put in the callback URL).
//
// Env (names only; values never stored in the DB): RAPIDOREACH_APP_KEY, RAPIDOREACH_APP_SECRET,
// RAPIDOREACH_CALLBACK_TOKEN. The App ID lives in provider.app_id (not a secret).
//
// Status handling:
//   C  credit amt * provider.reward_multiplier (manual-review cap applies in the pipeline)
//   F  never pays. Stored under `${transactionId}#screenout`, so a later C for the same id still pays.
//   P  never pays. Stored under `${transactionId}#overquota`, same reason.
//   R  reversal of the ORIGINAL credit (see sdk_conversion_reverse); stored under the plain id.
import { timingSafeEqual } from "crypto";
import type { SdkOfferwallAdapter } from "../types";
import { field, md5Hex, numericField, secureEquals } from "./_shared.server";

/** Exact (case-sensitive) constant-time compare for the callback token. */
function tokenEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isTest(payload: Record<string, unknown>): boolean {
  return field(payload, "test") === "1" || field(payload, "transactionId").toUpperCase().startsWith("TEST-");
}

type RapidoStatus = "C" | "F" | "P" | "R" | "unknown";

function parseStatus(payload: Record<string, unknown>): RapidoStatus {
  const raw = (field(payload, "status") || field(payload, "cmd")).toUpperCase();
  if (raw === "C" || raw === "COMPLETE" || raw === "COMPLETED") return "C";
  if (raw === "F" || raw === "SCREENOUT") return "F";
  if (raw === "P" || raw === "OVERQUOTA") return "P";
  if (raw === "R" || raw === "REVERSAL" || raw === "REVERSED") return "R";
  return "unknown";
}

export const rapidoreachSdkAdapter: SdkOfferwallAdapter = {
  slug: "rapidoreach",
  integrationType: "web_sdk",
  // A failed check must not write a conversion row (it would let anyone block a real transaction id).
  strictAuth: true,
  sensitiveParams: ["token", "offerHash", "txnHash"],

  verifyPostback: (provider, input) => {
    const params = input.params ?? {};

    // 1. Source IP (Vercel: derived from the platform-set headers, see the route's clientIp()).
    const allow = provider.postback_ip_allowlist ?? [];
    if (allow.length === 0 || !input.sourceIp || !allow.includes(input.sourceIp)) return false;

    // 2. URL secret token.
    if (!tokenEquals(process.env["RAPIDOREACH_CALLBACK_TOKEN"] ?? "", params["token"] ?? "")) return false;

    // 3. Legacy transaction hashes (both).
    const txId = field(params, "transactionId");
    const appKey = process.env["RAPIDOREACH_APP_KEY"] ?? "";
    const appSecret = process.env["RAPIDOREACH_APP_SECRET"] ?? "";
    if (!txId || !appKey || !appSecret) return false;
    const offerOk = secureEquals(md5Hex(txId + appKey), field(params, "offerHash"));
    const txnOk = secureEquals(md5Hex(txId + appSecret), field(params, "txnHash"));
    return offerOk && txnOk;
  },

  parsePostback: (_provider, payload) => {
    const txId = field(payload, "transactionId");
    const userRef = field(payload, "endUserId");
    const offerId = field(payload, "offerInvitationId") || undefined;
    // Never keep secrets in the stored copy.
    const raw = Object.fromEntries(
      Object.entries(payload).filter(([k]) => !["token", "offerHash", "txnHash"].includes(k)),
    ) as typeof payload;
    const base = { providerUserRef: userRef, providerOfferId: offerId, raw };

    if (isTest(payload)) {
      return { ...base, providerTransactionId: txId, currencyAmount: 0, testOnly: true };
    }

    switch (parseStatus(payload)) {
      case "C":
        return { ...base, providerTransactionId: txId, currencyAmount: Math.max(0, numericField(payload, "amt")) };
      case "R":
        return { ...base, providerTransactionId: txId, currencyAmount: 0, reversal: true };
      case "F":
        return { ...base, providerTransactionId: `${txId}#screenout`, currencyAmount: 0, noCreditReason: "screenout" };
      case "P":
        return { ...base, providerTransactionId: `${txId}#overquota`, currencyAmount: 0, noCreditReason: "overquota" };
      default:
        return { ...base, providerTransactionId: `${txId}#unknown_status`, currencyAmount: 0, noCreditReason: "unknown_status" };
    }
  },
};

export default rapidoreachSdkAdapter;
