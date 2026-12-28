/**
 * Typed errors from offer feed adapters, so the refresh code can treat them differently from bugs.
 */

/** Provider rejected our credentials (HTTP 401/403). Applies to every country. */
export class ProviderAuthError extends Error {
  readonly kind = "auth" as const;
}

/** A circuit breaker is open after an auth failure; the provider was NOT called. */
export class ProviderCircuitOpenError extends Error {
  readonly kind = "circuit_open" as const;
}

/** The provider fetch exceeded its time limit. */
export class ProviderTimeoutError extends Error {
  readonly kind = "timeout" as const;
}

/**
 * The provider's request limit is used up (our own shared limiter said no, or the provider answered 429).
 * Not a failure: the refresh is deferred and the cached feed keeps being served.
 */
export class ProviderRateLimitedError extends Error {
  readonly kind = "rate_limited" as const;
  constructor(
    readonly providerSlug: string,
    readonly retryAfterSeconds: number,
    message?: string,
  ) {
    super(message ?? `${providerSlug} request limit reached, retry in ${retryAfterSeconds}s`);
  }
}

export function isProviderAuthFailure(err: unknown): boolean {
  return err instanceof ProviderAuthError || err instanceof ProviderCircuitOpenError;
}
