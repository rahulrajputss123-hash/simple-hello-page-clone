import { createFileRoute } from "@tanstack/react-router";

/**
 * Analytics tracking endpoint
 * 
 * Accepts batched analytics events from the client tracker.
 * Validates event names against allow-list, checks properties size,
 * and stores events with user context.
 * 
 * Auth: Optional - body.access_token (Supabase JWT) is verified locally to set user_id.
 */

async function handle(request: Request) {
  try {
    // Parse request body
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return Response.json(
        { ok: false, error: "invalid json" },
        { status: 400 }
      );
    }

    // Basic payload validation
    if (!payload || typeof payload !== "object" || !("events" in payload)) {
      return Response.json(
        { ok: false, error: "missing events array" },
        { status: 400 }
      );
    }

    // user_id: verify the access token from the body locally (no network call). Invalid or
    // missing token means an anonymous event, which is fine.
    const { verifyAccessTokenLocally } = await import("@/lib/analytics/verify-jwt.server");
    const userId = await verifyAccessTokenLocally(
      (payload as { access_token?: unknown }).access_token,
    );

    // Process events
    const { trackEventsImpl } = await import("@/lib/analytics/track.server");
    const result = await trackEventsImpl(
      payload as { anon_id: string | null; events: unknown[] },
      userId
    );

    // Return success even if some events were rejected (log them for debugging)
    if (result.rejected.length > 0) {
      console.warn("[analytics] rejected events:", result.rejected);
    }

    return Response.json({
      ok: result.ok,
      accepted: result.accepted,
      rejected: result.rejected,
    });
  } catch (err) {
    console.error("[analytics] track error:", err);
    return Response.json(
      { ok: false, error: "internal error" },
      { status: 500 }
    );
  }
}

export const Route = createFileRoute("/api/analytics/track")({
  server: {
    handlers: {
      POST: async ({ request }) => handle(request),
    },
  },
});
