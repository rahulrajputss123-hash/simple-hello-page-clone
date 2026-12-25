// Playtime Ads: iFrame offerwall (wall URL + S2S postback).
// Docs: https://docs.playtimeads.com/iframe-integration/setup-postback.md
//
// Wall:  https://web.playtimeads.com/index.php?app_id=<iframe app key>&user_id=<our user id>
//
// Postback (GET, we configure the macro template in the Playtime dashboard):
//   user_id offer_id event payout(USD) signature callback_type appKey ...
//   signature = sha1(user_id + offer_id + event + APP_KEY + APP_SECRET)   [iframe doc]
//
// callback_type: 1 = API callback, 2 = direct offer callback, 3 = iFrame callback.
//   * ONLY type 3 (our iframe wall) is credited, and only with a valid signature.
//   * Types 1/2 are NEVER credited. The (redacted) payload is stored as a rejected conversion row and
//     logged, so the API-flow signature formula can be confirmed with Playtime support first.
//
// Authentication (all must hold; a failure writes nothing, see strictAuth):
//   1. ?token= equals PLAYTIME_CALLBACK_TOKEN (a secret we put in the callback URL template).
//   2. For type 3: signature matches, and appKey (if sent) equals PLAYTIME_IFRAME_APP_KEY.
//   3. Source IP is checked only when provider.postback_ip_allowlist is not empty (Playtime does not
//      publish its callback IPs).
//
// Env (names only): PLAYTIME_IFRAME_APP_KEY, PLAYTIME_IFRAME_APP_SECRET, PLAYTIME_CALLBACK_TOKEN.
// These are the IFRAME keys. The Offers-API keys are separate (PLAYTIME_API_APP_KEY / PLAYTIME_API_SECRET_KEY).
//
// There is no transaction id in the postback, so the dedupe key is user_id + offer_id + event:
// each (user, offer, event) pays once.
import { createHash } from "crypto";
import type { SdkOfferwallAdapter } from "../types";
import { field, numericField, secureEquals } from "./_shared.server";
import { timingSafeEqual } from "crypto";

const SENSITIVE = ["token", "signature", "appKey"];

function tokenEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function sha1Hex(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

/** Playtime iframe signature. */
export function playtimeIframeSignature(userId: string, offerId: string, event: string, appKey: string, appSecret: string): string {
  return sha1Hex(`${userId}${offerId}${event}${appKey}${appSecret}`);
}

export const playtimeSdkAdapter: SdkOfferwallAdapter = {
  slug: "playtime",
  integrationType: "web_sdk",
  strictAuth: true,
  sensitiveParams: SENSITIVE,

  verifyPostback: (provider, input) => {
    const params = input.params ?? {};

    const allow = provider.postback_ip_allowlist ?? [];
    if (allow.length > 0 && (!input.sourceIp || !allow.includes(input.sourceIp))) return false;

    if (!tokenEquals(process.env["PLAYTIME_CALLBACK_TOKEN"] ?? "", params["token"] ?? "")) return false;

    // Signature only for the iframe callback we credit. Other types cannot be verified (formula
    // unknown) and are never credited, they are only logged after the token check.
    if (field(params, "callback_type") !== "3") return true;

    const appKey = process.env["PLAYTIME_IFRAME_APP_KEY"] ?? "";
    const appSecret = process.env["PLAYTIME_IFRAME_APP_SECRET"] ?? "";
    if (!appKey || !appSecret) return false;
    const sentKey = field(params, "appKey");
    if (sentKey && !tokenEquals(appKey, sentKey)) return false;
    const expected = playtimeIframeSignature(
      field(params, "user_id"),
      field(params, "offer_id"),
      field(params, "event"),
      appKey,
      appSecret,
    );
    return secureEquals(expected, field(params, "signature"));
  },

  parsePostback: (_provider, payload) => {
    const userRef = field(payload, "user_id");
    const offerId = field(payload, "offer_id");
    const event = field(payload, "event");
    const type = field(payload, "callback_type");
    const raw = Object.fromEntries(Object.entries(payload).filter(([k]) => !SENSITIVE.includes(k))) as typeof payload;
    const base = { providerUserRef: userRef, providerOfferId: offerId || undefined, raw };

    if (type === "3") {
      return {
        ...base,
        providerTransactionId: userRef && offerId ? `${userRef}:${offerId}:${event || "-"}` : "",
        currencyAmount: Math.max(0, numericField(payload, "payout")),
      };
    }

    // Types 1 / 2 / missing: never credit; keep the payload for review (one row per distinct payload).
    const digest = sha1Hex(JSON.stringify(Object.entries(raw).sort(([a], [b]) => a.localeCompare(b)))).slice(0, 16);
    return {
      ...base,
      providerTransactionId: `playtime-type${type || "none"}:${digest}`,
      currencyAmount: 0,
      noCreditReason: type === "1" ? "api_callback_not_credited" : "unsupported_callback_type",
    };
  },
};

export default playtimeSdkAdapter;
