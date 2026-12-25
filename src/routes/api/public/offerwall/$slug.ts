import { createFileRoute } from "@tanstack/react-router";
import { trustedClientIp } from "@/lib/automation/client-ip";

/**
 * Generic SDK offerwall postback endpoint.
 * Providers may call it with GET (query string) or POST (form / JSON body).
 * Caller verification, dedupe and crediting live in the automation pipeline.
 */

function headerMap(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function handle(request: Request, slug: string) {
  const url = new URL(request.url);
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });

  let rawBody = "";
  if (request.method !== "GET" && request.method !== "HEAD") {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      try {
        const form = await request.formData();
        form.forEach((value, key) => {
          if (typeof value === "string") params[key] = value;
        });
      } catch {
        // Malformed multipart body — fall through to query-param handling.
      }
    } else {
      rawBody = await request.text();
      try {
        if (contentType.includes("application/json") && rawBody) {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          for (const [key, value] of Object.entries(parsed)) {
            if (value !== null && typeof value !== "object") params[key] = String(value);
          }
        } else if (rawBody) {
          new URLSearchParams(rawBody).forEach((value, key) => {
            params[key] = value;
          });
        }
      } catch {
        // Malformed bodies fall through to query-param handling.
      }
    }
  }
  const { processSdkPostback } = await import("@/lib/automation/postback.server");
  const result = await processSdkPostback({
    slug,
    params,
    rawBody,
    headers: headerMap(request),
    sourceIp: trustedClientIp(request.headers),
  });

  const status = result.ok ? 200 : result.status === "rejected" ? 400 : 200;
  if (slug === "adswedmedia") {
    // AdswedMedia reads a literal plain-text body: "OK" = newly credited,
    // "DUP" = already processed (stop retrying), otherwise an error string.
    const body = result.status === "duplicate" ? "DUP" : result.ok ? "OK" : "ERROR";
    return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
  }
  if (slug === "bitcotasks" || slug === "revtoo") {
    // BitcoTasks: return "ok" for ANY validly signed postback (including debug=1, status=2)
    // Only invalid signature or unknown user returns "error"
    const okText = result.ok || result.status === "duplicate" || result.reason === "zero_reward" ? "ok" : "error";
    return new Response(okText, { status, headers: { "Content-Type": "text/plain" } });
  }
  if (slug === "cpxresearch" || slug === "theoremreach") {
    // CPX Research / TheoremReach: return 200 for valid postbacks (including zero_reward like type=bonus/out)
    // Only invalid signature or unknown user returns 400
    const responseStatus = result.ok || result.status === "duplicate" || result.reason === "zero_reward" ? 200 : 400;
    return Response.json(result, { status: responseStatus });
  }
  if (slug === "rapidoreach" || slug === "playtime") {
    // RapidoReach / Playtime treat only HTTP 200 as delivered and retries anything else. Valid callbacks that
    // intentionally pay nothing (screenout, overquota, test, pending manual review) are still 200.
    const noPay = ["zero_reward", "screenout", "overquota", "unknown_status", "test_callback", "api_callback_not_credited", "unsupported_callback_type"];
    const delivered = result.ok || result.status === "duplicate" || (result.reason ? noPay.includes(result.reason) : false);
    return Response.json(result, { status: delivered ? 200 : 400 });
  }
  if (slug === "torox") {
    // Torox requires "1" for success/duplicate, "0" for failure
    const body = result.ok || result.status === "duplicate" ? "1" : "0";
    return new Response(body, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return Response.json(result, { status });
}

export const Route = createFileRoute("/api/public/offerwall/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handle(request, params.slug),
      POST: async ({ request, params }) => handle(request, params.slug),
    },
  },
});
