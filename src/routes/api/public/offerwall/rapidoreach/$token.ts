import { createFileRoute } from "@tanstack/react-router";

/**
 * RapidoReach callback with the secret token in the URL PATH:
 *   https://cashgpt.in/api/public/offerwall/rapidoreach/<RAPIDOREACH_CALLBACK_TOKEN>
 *
 * RapidoReach appends its parameters as "?cmd=C&userId=...". A token kept in the query string
 * ("...rapidoreach?token=X") would collide with that "?", so the token travels in the path. The
 * request is handled exactly like /api/public/offerwall/rapidoreach (same verification: IP allowlist,
 * token, offerHash, txnHash); this route only moves the token into the `token` parameter.
 */
async function handle(request: Request, token: string) {
  const { handleSdkPostbackRequest } = await import("@/lib/automation/sdk-postback-http.server");
  return handleSdkPostbackRequest(request, "rapidoreach", { token });
}

export const Route = createFileRoute("/api/public/offerwall/rapidoreach/$token")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handle(request, params.token),
      POST: async ({ request, params }) => handle(request, params.token),
    },
  },
});
