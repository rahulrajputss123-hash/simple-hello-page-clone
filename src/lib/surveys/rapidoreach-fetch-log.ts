/**
 * Light log of RapidoReach survey fetches, to see how often users get surveys, none, or an error.
 *
 * One line per user per hour at most (kept in memory, per server instance, so the worst case is one
 * line per user per hour per instance). Logged: our internal user id, country code, result, survey
 * count. NEVER logged: IP address, API key, RapidoReach UID, city, URLs or error messages.
 */
const LOG_INTERVAL_MS = 60 * 60 * 1000;
const MAX_TRACKED_USERS = 5_000;

const lastLoggedAt = new Map<string, number>();

/** Results worth naming; anything else is reported as plain "error". */
const KNOWN_RESULTS = new Set([
  "SUCCESS",
  "NOT_FOUND",
  "FRAUD_BLOCKED",
  "INVALID_PROFILE",
  "COUNTRY_LANGUAGE_UNSUPPORTED",
]);

export function normalizeRapidoReachResult(code: string | null | undefined): string {
  return code && KNOWN_RESULTS.has(code) ? code : "error";
}

/** True (and remembers it) when this user has not been logged within the last hour. */
export function shouldLogRapidoReachFetch(userId: string, now: number = Date.now()): boolean {
  const last = lastLoggedAt.get(userId);
  if (last !== undefined && now - last < LOG_INTERVAL_MS) return false;
  if (lastLoggedAt.size >= MAX_TRACKED_USERS) {
    // Drop entries older than the interval; if still full, drop the oldest half.
    for (const [id, at] of lastLoggedAt) if (now - at >= LOG_INTERVAL_MS) lastLoggedAt.delete(id);
    if (lastLoggedAt.size >= MAX_TRACKED_USERS) {
      let i = 0;
      for (const id of lastLoggedAt.keys()) {
        if (i++ >= MAX_TRACKED_USERS / 2) break;
        lastLoggedAt.delete(id);
      }
    }
  }
  lastLoggedAt.set(userId, now);
  return true;
}

/** Builds the log line (exported for tests). */
export function formatRapidoReachFetchLine(input: {
  userId: string;
  country: string;
  result: string;
  surveyCount: number;
}): string {
  const country = /^[A-Z]{2}$/.test(input.country) ? input.country : "??";
  return `[rapidoreach-survey-fetch] user=${input.userId} country=${country} result=${input.result} surveys=${input.surveyCount}`;
}

export function logRapidoReachFetch(input: {
  userId: string;
  country: string;
  code: string | null | undefined;
  surveyCount: number;
  now?: number;
}): void {
  if (!shouldLogRapidoReachFetch(input.userId, input.now)) return;
  console.log(
    formatRapidoReachFetchLine({
      userId: input.userId,
      country: input.country,
      result: normalizeRapidoReachResult(input.code),
      surveyCount: input.surveyCount,
    }),
  );
}

/** Test helper. */
export function resetRapidoReachFetchLog(): void {
  lastLoggedAt.clear();
}
