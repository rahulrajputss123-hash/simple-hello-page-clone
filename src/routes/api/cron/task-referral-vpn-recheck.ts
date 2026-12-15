import { createFileRoute } from "@tanstack/react-router";

/**
 * Scheduled VPN recheck and payment retry for task referral signups.
 *
 * This cron job:
 * 1. Finds signups with vpn_status = 'pending' or 'check_failed'
 * 2. Rechecks VPN status using proxycheck.io
 * 3. Calls set_task_referral_vpn(signup_id, new_status) to update status
 * 4. Calls retry_task_referral_payments() to process any newly qualified signups
 *
 * Schedule: Every 6 hours (0 star/6 star star star format in vercel.json)
 * Auth: Authorization: Bearer must equal OFFER_FEED_CRON_SECRET (same as other crons)
 *
 * Manual trigger: /api/cron/task-referral-vpn-recheck?secret=YOUR_SECRET
 */

/** Constant-time string compare */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

function isAuthorized(request: Request): boolean {
  const secret = process.env["OFFER_FEED_CRON_SECRET"];
  if (!secret) return false;
  const url = new URL(request.url);
  const provided =
    request.headers.get("x-cron-secret") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    url.searchParams.get("secret");
  if (!provided) return false;
  return safeEqual(provided, secret);
}

async function handle(request: Request) {
  if (!isAuthorized(request)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { detectIpFromRequest } = await import("@/lib/offers/geo.server");

    // 1. Find signups with pending or failed VPN checks
    const { data: signups, error: fetchError } = await supabaseAdmin
      .from("task_referral_signups")
      .select("id, signup_ip")
      .in("vpn_status", ["pending", "check_failed"])
      .in("status", ["joined", "qualified"]) // Only recheck active signups
      .limit(100);

    if (fetchError) {
      console.error("[task-referral-cron] Failed to fetch signups:", fetchError);
      return Response.json({ ok: false, error: "fetch_failed" }, { status: 500 });
    }

    if (!signups || signups.length === 0) {
      return Response.json({ ok: true, rechecked: 0, paid: 0, message: "No pending checks" });
    }

    let rechecked = 0;
    const apiKey = process.env.PROXYCHECK_API_KEY;

    // 2. Recheck each signup's VPN status
    for (const signup of signups) {
      if (!signup.signup_ip || !apiKey) {
        // No IP or no API key - mark as check_failed
        await supabaseAdmin.rpc("set_task_referral_vpn", {
          p_signup_id: signup.id,
          p_vpn_status: "check_failed",
        });
        rechecked++;
        continue;
      }

      try {
        const response = await fetch(
          `https://proxycheck.io/v2/${signup.signup_ip}?key=${apiKey}&vpn=1&asn=1`,
          { method: "GET", signal: AbortSignal.timeout(10000) }
        );

        let newStatus: "clean" | "detected" | "check_failed" = "check_failed";

        if (response.ok) {
          const result = await response.json();
          const ipData = result[signup.signup_ip];
          if (ipData && ipData.proxy !== undefined) {
            newStatus = ipData.proxy === "yes" ? "detected" : "clean";
          }
        }

        // Update VPN status (this may also trigger payment if now eligible)
        await supabaseAdmin.rpc("set_task_referral_vpn", {
          p_signup_id: signup.id,
          p_vpn_status: newStatus,
        });

        rechecked++;
      } catch (error) {
        console.error(`[task-referral-cron] VPN check failed for ${signup.id}:`, error);
        // Continue with next signup
      }
    }

    // 3. Retry payments for any signups that are now qualified
    const { data: paidCount, error: retryError } = await supabaseAdmin.rpc(
      "retry_task_referral_payments",
      { p_limit: 100 }
    );

    if (retryError) {
      console.error("[task-referral-cron] Payment retry failed:", retryError);
      return Response.json({ 
        ok: true, 
        rechecked, 
        paid: 0, 
        error: "retry_failed" 
      });
    }

    return Response.json({ 
      ok: true, 
      rechecked, 
      paid: paidCount || 0 
    });
  } catch (err) {
    console.error("[task-referral-cron] Unexpected error:", err);
    return Response.json({ ok: false, error: "unexpected_error" }, { status: 500 });
  }
}

export const Route = createFileRoute("/api/cron/task-referral-vpn-recheck")({
  server: {
    handlers: {
      GET: async ({ request }) => handle(request),
      POST: async ({ request }) => handle(request),
    },
  },
});
