/**
 * Casino / multi-step classification for offers (set at sync time, stored on `offers`).
 *
 * The casino keyword list MIRRORS the SQL function public.offer_looks_like_casino (migration
 * 20270928000000_home_sections_ranking.sql, used for the backfill). Keep both in sync.
 * Admin override: offers.casino_manual = true means sync never overwrites offers.is_casino.
 */

/** Same words and word boundaries as the SQL regex (\y = \b). */
const CASINO_PATTERN = new RegExp(
  "\\b(casino|slots?\\b|roulette|poker|jackpot|wager|gambl|bingo|sportsbook|" +
    "stake\\.(com|us)|roobet|rollbit|bc\\.game|duelbits|bitsler|cases\\.gg|whale\\.io|originals\\.io|tooniebet|" +
    "1xbet|bet365|betway|mostbet|melbet|parimatch|22bet|bitstarz|draftkings|fanduel|betmgm|pokerstars|chumba|luckyland)",
  "i",
);

export function classifyCasino(title: string | null | undefined, description: string | null | undefined): boolean {
  return CASINO_PATTERN.test(`${title ?? ""} ${description ?? ""}`);
}

/** True when the provider payload lists more than one event/milestone (`events`, or Playtime's `payoutEvents`). */
export function isMultiStepPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  return count(r["events"]) > 1 || count(r["payoutEvents"]) > 1;
}
