import { createFileRoute } from "@tanstack/react-router";

/**
 * Public postback endpoint for CPAlead feed/wall offers.
 * 
 * CPAlead sends postbacks to this URL with password verification.
 * 
 * URL format (configured in CPAlead publisher dashboard):
 * https://yourdomain.com/api/public/feed-postback/cpalead?subid={subid}&subid2={subid2}&lead_id={lead_id}&campaign_id={campaign_id}&campaign_name={campaign_name}&payout={payout}&country_iso={country_iso}&ip_address={ip_address}&event_key={event_key}&gateway_id={gateway_id}&password={password}
 * 
 * Query parameters (all from CPAlead macros):
 * - subid: User UUID
 * - subid2: Source type ("feed" or "wall")
 * - campaign_id: Campaign/offer ID (external_offer_id)
 * - campaign_name: Offer name (optional, logged only)
 * - payout: Network payout in USD (positive=credit, negative=reversal)
 * - lead_id: Transaction ID for wall (deduplication key)
 * - txid: Transaction ID for feed (fallback if lead_id missing)
 * - password: Postback password (from CPALEAD_POSTBACK_PASSWORD env var)
 * - ip: User's IP address (optional, logged only)
 * - country: User's country code (optional, logged only)
 * - action: Action type (optional, logged only)
 * 
 * Security:
 * - Constant-time password verification (from env var CPALEAD_POSTBACK_PASSWORD)
 * - Optional IP allowlist: 34.69.179.33 (enabled via CPALEAD_IP_CHECK=true)
 * - UUID format validation before DB query
 * - Idempotent: duplicate (provider_slug='cpalead', external_lead_id=txid) returns 200 "OK"
 * - Never runs unauthenticated (rejects if password env var missing)
 * 
 * Reversal handling:
 * - payout < 0: Do not credit, wallet untouched
 * - Still returns 200 "OK" to acknowledge the reversal
 * 
 * Response requirements:
 * - Must respond HTTP 200 with body "OK" or "1" for success/duplicate/reversal
 * - Must respond HTTP 401 for invalid password or missing password config
 * - Must respond HTTP 400 for invalid parameters or other errors
 * - CPAlead retries on non-200 response, so must be idempotent
 * 
 * Returns:
 * - 200 "OK" for success, duplicates, and reversals
 * - 401 for invalid password or missing password config
 * - 400 for invalid parameters or other errors
 */

function clientIp(request: Request): string | null {
  const header =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for");
  if (!header) return null;
  return header.split(",")[0]?.trim() ?? null;
}

async function handle(request: Request) {
  const url = new URL(request.url);
  
  // Extract query parameters
  const subid = url.searchParams.get("subid") ?? "";
  const subid2 = url.searchParams.get("subid2") ?? undefined;
  const campaign_id = url.searchParams.get("campaign_id") ?? "";
  const campaign_name = url.searchParams.get("campaign_name") ?? undefined;
  const payout = url.searchParams.get("payout") ?? "";
  const lead_id = url.searchParams.get("lead_id") ?? undefined;
  const txid = url.searchParams.get("txid") ?? undefined;
  const password = url.searchParams.get("password") ?? "";
  const ip = url.searchParams.get("ip") ?? undefined;
  const country = url.searchParams.get("country") ?? undefined;
  const action = url.searchParams.get("action") ?? undefined;

  // Import and process postback
  const { processCPAleadPostback } = await import("@/lib/offers/cpalead-postback.server");
  
  const result = await processCPAleadPostback(
    {
      subid,
      subid2,
      campaign_id,
      campaign_name,
      payout,
      lead_id,
      txid,
      password,
      ip,
      country,
      action,
    },
    clientIp(request),
  );

  // CPAlead expects "OK" or "1" for success/duplicate/reversal
  if (result.ok) {
    // Success, duplicate, or reversal acknowledged
    return new Response("OK", { status: 200 });
  }

  // Return appropriate error status
  if (
    result.reason === "invalid_password" ||
    result.reason === "password_not_configured"
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  // Retriable errors return 500 so CPAlead retries
  const retriableReasons = ["wallet_credit_failed", "database_error", "conversion_insert_failed"];
  if (retriableReasons.includes(result.reason || "")) {
    return new Response("Internal Server Error", { status: 500 });
  }

  // Other errors return 400
  return new Response(result.reason ?? "Bad Request", { status: 400 });
}

export const Route = createFileRoute("/api/public/feed-postback/cpalead")({
  server: {
    handlers: {
      GET: async ({ request }) => handle(request),
      POST: async ({ request }) => handle(request),
    },
  },
});
