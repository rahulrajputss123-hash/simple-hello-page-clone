import { createFileRoute } from "@tanstack/react-router";

/**
 * Scheduled background refresh for the offer feed cache.
 *
 * Not a per-request live fetch — this is meant to be hit by a cron scheduler on an interval.
 * Refreshes the default country + top signup countries first (all providers), then the most
 * expired cache rows. Each task is claimed via claim_feed_refresh; no new task starts after 240 s (whole run ends by ~285 s).
 * Response JSON always includes processed / skippedLocked / skippedBudget counts.
 *
 * Triggered once a day by Vercel Cron (schedule 0 3 * * *).
 * Auth: Authorization: Bearer must equal OFFER_FEED_CRON_SECRET.
 *
 * Manual trigger example: /api/cron/refresh-offer-feed?secret=YOUR_SECRET
 * The route also accepts the secret via the `x-cron-secret` header or `?secret=` query param.
 */

/** Constant-time string compare (portable — avoids node:crypto for edge/worker runtimes). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

function isAuthorized(request: Request): boolean {
  // Accept either OFFER_FEED_CRON_SECRET (custom) or CRON_SECRET (Vercel standard)
  const offerFeedSecret = process.env["OFFER_FEED_CRON_SECRET"];
  const cronSecret = process.env["CRON_SECRET"];
  
  // Reject if both configured secrets are empty/undefined
  if (!offerFeedSecret && !cronSecret) return false;
  
  const url = new URL(request.url);
  const provided =
    request.headers.get("x-cron-secret") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    url.searchParams.get("secret");
  
  // Reject if no secret provided
  if (!provided) return false;
  
  // Check against both secrets (only if they are non-empty)
  if (offerFeedSecret && safeEqual(provided, offerFeedSecret)) return true;
  if (cronSecret && safeEqual(provided, cronSecret)) return true;
  
  return false;
}

async function handle(request: Request) {
  // Time budget (240 s start budget, enforced in refreshAllFeedsImpl) counts from here.
  const startedAt = Date.now();
  if (!isAuthorized(request)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const { refreshAllFeedsImpl } = await import("@/lib/offers/feed-cache.server");
    const summary = await refreshAllFeedsImpl(force, startedAt);
    return Response.json({ ok: true, ...summary });
  } catch (err) {
    // Log the real error server-side; don't leak internal details to the caller.
    console.error("[offer-feed-cron] refresh failed:", err);
    return Response.json(
      {
        ok: false,
        error: "refresh failed",
        processed: 0,
        skippedLocked: 0,
        skippedBudget: 0,
        snapshotsBuilt: 0,
        snapshotsSkipped: 0,
        cpu: null,
        dbRoundTrips: 0,
        imagesConverted: 0,
        imagesFailed: 0,
        imagesCpuMs: 0,
        skippedBreaker: 0,
        skippedRateLimited: 0,
        breakerTripped: [],
        durationMs: Date.now() - startedAt,
      },
      { status: 500 },
    );
  }
}

export const Route = createFileRoute("/api/cron/refresh-offer-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => handle(request),
      POST: async ({ request }) => handle(request),
    },
  },
});
