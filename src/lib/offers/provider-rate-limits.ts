/**
 * Request limits of feed providers that publish one. Enforced across ALL serverless instances by the
 * reserve_provider_api_call RPC (see migration 20270930000000), so cron, user-triggered background
 * refreshes and the admin button share one budget.
 *
 * `max` is kept one below the published limit as a safety margin.
 *   AdswedMedia: 20 requests / 60 min  -> 18 / 3600 s
 *   GemiAd:      5 requests / min      -> 4 / 60 s
 */
export type ProviderApiLimit = { max: number; windowSeconds: number; on429RetrySeconds: number };

export const PROVIDER_API_LIMITS: Record<string, ProviderApiLimit> = {
  adswedmedia: { max: 18, windowSeconds: 3600, on429RetrySeconds: 900 },
  gemiad: { max: 4, windowSeconds: 60, on429RetrySeconds: 120 },
};

/** Adapter messages that mean "limit reached" (GemiAd HTTP 429, AdswedMedia in-process guard). */
export function isRateLimitMessage(message: string): boolean {
  return /rate limit/i.test(message);
}

/**
 * In-memory sliding window, used ONLY when the shared limiter RPC is unavailable (never fail open).
 * Per instance, so it is stricter than needed, not looser.
 */
export function createLocalLimiter(now: () => number = Date.now) {
  const calls = new Map<string, number[]>();
  return function reserve(slug: string, limit: Pick<ProviderApiLimit, "max" | "windowSeconds">): number {
    const windowMs = limit.windowSeconds * 1000;
    const t = now();
    const list = (calls.get(slug) ?? []).filter((x) => t - x < windowMs);
    if (list.length >= limit.max) {
      calls.set(slug, list);
      return Math.max(1, Math.ceil((list[0]! + windowMs - t) / 1000));
    }
    list.push(t);
    calls.set(slug, list);
    return 0;
  };
}
