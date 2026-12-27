/**
 * Home "Games" / "Apps" sections: eligibility, scoring and arrangement. Pure (no I/O).
 *
 *  - Eligibility (per offer, country-level):   sectionEligibility()
 *  - Scores (once per snapshot rebuild, from offer_rank_stats loaded in ONE query): computeSectionScores()
 *  - Arrangement (per request, after the user's hidden/platform filter, all in memory): arrangeSection()
 *
 * Both the Home carousels and "View all" call arrangeSection() with the same inputs, so they show the
 * same ranked order. Home takes the first HOME_SECTION_LIMIT items.
 */

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

/** Providers whose offers may only appear in the Home sections when they are casino offers. */
export const HOME_SECTION_RESTRICTED_PROVIDERS: readonly string[] = ["revtoo"];

/** Cards per Home carousel (before the "View all" card). */
export const HOME_SECTION_LIMIT = 10;
/** Offers with fewer clicks than this (30 days) are "unproven": they use the prior and may be explored. */
export const MIN_CLICKS_FOR_OWN_RATE = 15;
/** Strength of the prior (virtual clicks). */
export const PRIOR_STRENGTH = 20;
/** The first window of the list where casino / exploration slots are fixed. */
export const FIRST_WINDOW = 12;
/** 1-based positions of casino offers in the first window (max 3). */
export const CASINO_POSITIONS: readonly number[] = [3, 6, 10];
/** 1-based positions reserved for exploration offers in the first window (2 slots). */
export const EXPLORE_POSITIONS: readonly number[] = [5, 9];
/** After the first window a casino offer sits at every Nth position. */
export const CASINO_EVERY = 4;
/** No more than this many consecutive offers from one provider. */
export const MAX_PROVIDER_RUN = 2;

const APPS_CATEGORIES: readonly string[] = ["App Install", "Trial"];

export type SectionKey = "games" | "apps";

// ---------------------------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------------------------

export type EligibilityInput = {
  /** "manual" = created by an admin in the panel. */
  source?: string | null;
  provider_slug?: string | null;
  category: string | null;
  is_multi_step: boolean;
  is_casino: boolean;
};

/**
 * Games: category 'Games' OR multi-step OR casino.
 * Apps:  NOT games, NOT multi-step, category in (App Install, Trial) or NULL, OR casino.
 * Manual (admin-created) offers are never eligible: they stay in Featured Offers only.
 * Restricted providers (revtoo) are eligible only when the offer is a casino offer.
 * `casinoBlocked` (user country is in casino_blocked_countries) removes casino offers from both.
 */
export function sectionEligibility(o: EligibilityInput, casinoBlocked = false): Record<SectionKey, boolean> {
  // Offers an admin created by hand belong in Featured Offers only, never in Games / Apps.
  if (o.source === "manual") return { games: false, apps: false };
  if (o.is_casino && casinoBlocked) return { games: false, apps: false };
  if (!o.is_casino && o.provider_slug && HOME_SECTION_RESTRICTED_PROVIDERS.includes(o.provider_slug)) {
    return { games: false, apps: false };
  }
  const gameLike = o.category === "Games" || o.is_multi_step;
  const games = gameLike || o.is_casino;
  const apps = o.is_casino || (!gameLike && (o.category == null || APPS_CATEGORIES.includes(o.category)));
  return { games, apps };
}

// ---------------------------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------------------------

/** offer_rank_stats rows keyed `${offerId}|${country}` ('*' = global). */
export type RankStatsMap = Map<string, { clicks: number; completions: number }>;

/** Parses the jsonb returned by get_offer_rank_stats: [[offer_id, country, clicks, completions], ...]. */
export function parseRankStatsPayload(payload: unknown): RankStatsMap {
  const map: RankStatsMap = new Map();
  if (!Array.isArray(payload)) return map;
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const [offerId, country, clicks, completions] = row as [unknown, unknown, unknown, unknown];
    if (typeof offerId !== "string" || typeof country !== "string") continue;
    map.set(`${offerId}|${country}`, {
      clicks: Math.max(0, Number(clicks) || 0),
      completions: Math.max(0, Number(completions) || 0),
    });
  }
  return map;
}

export type ScoreInput = EligibilityInput & {
  id: string;
  provider_id?: string | null;
  source?: string | null;
  admin_priority: number;
  reward_amount: number;
};

/** What the snapshot stores per offer (`_r`). g/a present = eligible for that section. */
export type OfferRank = {
  /** Games score, 0-1. */
  g?: number;
  /** Apps score, 0-1. */
  a?: number;
  /** clicks_30d in the user's country (exploration rule). */
  k: number;
  /** admin_priority (> 0 = pinned first). */
  p: number;
};

const providerKey = (o: { provider_slug?: string | null; provider_id?: string | null; source?: string | null }) =>
  o.provider_slug ?? o.provider_id ?? o.source ?? "manual";

const round5 = (n: number) => Math.round(n * 100000) / 100000;

function normalizeRange(values: number[]): (v: number) => number {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || max === min) return () => 0.5;
  return (v) => (v - min) / (max - min);
}

/**
 * Scores every eligible offer for one country.
 *
 *  prior_cr(provider, category) = (sum completions + 1) / (sum clicks + 20)         [global rows]
 *  offer_cr = (completions + 20 * prior_cr) / (clicks + 20)
 *  Country stats are used when clicks >= 15; below that they are blended with the global row:
 *      w = min(1, country_clicks / 15);  cr = w * cr_country + (1 - w) * cr_global
 *  score = 0.65 * norm(offer_cr) + 0.25 * norm(log1p(completions)) + 0.10 * norm(log(reward))
 *  norm() is min-max within the section's eligible list.
 */
export function computeSectionScores(
  offers: readonly ScoreInput[],
  stats: RankStatsMap,
  country: string,
  casinoBlocked: boolean,
): Map<string, OfferRank> {
  const global = (id: string) => stats.get(`${id}|*`) ?? { clicks: 0, completions: 0 };
  const local = (id: string) => stats.get(`${id}|${country}`) ?? { clicks: 0, completions: 0 };

  // Prior per (provider, category) from the global rows of ALL offers (stable, not eligibility-dependent).
  const groups = new Map<string, { clicks: number; completions: number }>();
  for (const o of offers) {
    const g = global(o.id);
    const key = `${providerKey(o)}|${o.category ?? ""}`;
    const cur = groups.get(key) ?? { clicks: 0, completions: 0 };
    cur.clicks += g.clicks;
    cur.completions += g.completions;
    groups.set(key, cur);
  }
  const priorOf = (o: ScoreInput) => {
    const g = groups.get(`${providerKey(o)}|${o.category ?? ""}`) ?? { clicks: 0, completions: 0 };
    return (g.completions + 1) / (g.clicks + PRIOR_STRENGTH);
  };

  type Row = { o: ScoreInput; cr: number; comp: number; k: number; elig: Record<SectionKey, boolean> };
  const rows: Row[] = offers.map((o) => {
    const prior = priorOf(o);
    const l = local(o.id);
    const g = global(o.id);
    const crOf = (s: { clicks: number; completions: number }) => (s.completions + PRIOR_STRENGTH * prior) / (s.clicks + PRIOR_STRENGTH);
    const w = Math.min(1, l.clicks / MIN_CLICKS_FOR_OWN_RATE);
    return {
      o,
      cr: w * crOf(l) + (1 - w) * crOf(g),
      comp: w * l.completions + (1 - w) * g.completions,
      k: l.clicks,
      elig: sectionEligibility(o, casinoBlocked),
    };
  });

  const result = new Map<string, OfferRank>();
  for (const o of offers) result.set(o.id, { k: local(o.id).clicks, p: Math.max(0, Math.trunc(o.admin_priority || 0)) });

  for (const section of ["games", "apps"] as const) {
    const list = rows.filter((r) => r.elig[section]);
    if (list.length === 0) continue;
    const nCr = normalizeRange(list.map((r) => r.cr));
    const nComp = normalizeRange(list.map((r) => Math.log1p(r.comp)));
    const nRew = normalizeRange(list.map((r) => Math.log(Math.max(r.o.reward_amount, 0.01))));
    for (const r of list) {
      const score = round5(0.65 * nCr(r.cr) + 0.25 * nComp(Math.log1p(r.comp)) + 0.1 * nRew(Math.log(Math.max(r.o.reward_amount, 0.01))));
      const rank = result.get(r.o.id)!;
      if (section === "games") rank.g = score;
      else rank.a = score;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Arrangement
// ---------------------------------------------------------------------------------------------

export type SectionEntry<T> = {
  item: T;
  id: string;
  title: string;
  provider: string;
  score: number;
  /** clicks_30d in the user's country. */
  clicks: number;
  casino: boolean;
  /** admin_priority; > 0 = pinned first. */
  priority: number;
};

/** Normalised title for cross-network duplicate detection: lowercase, [GEO] / (tags) removed. */
export function normalizeTitle(title: string): string {
  const stripped = title
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || title.toLowerCase().trim();
}

/** Small deterministic PRNG (mulberry32) seeded from a string. */
function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], seed: string): T[] {
  const arr = [...items];
  const rand = seededRandom(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j] as T, arr[i] as T];
  }
  return arr;
}

const byScore = <T,>(a: SectionEntry<T>, b: SectionEntry<T>) => b.score - a.score || a.id.localeCompare(b.id);
const byPriority = <T,>(a: SectionEntry<T>, b: SectionEntry<T>) => b.priority - a.priority || byScore(a, b);

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export function isCasinoSlot(position: number): boolean {
  return CASINO_POSITIONS.includes(position) || (position > FIRST_WINDOW && position % CASINO_EVERY === 0);
}

/**
 * Final order of one section for one user.
 *
 *  1. entries in `excludeIds` are dropped (Home: Apps skips what Games already shows)
 *  2. same normalised title from several networks: keep the pinned / highest-score one
 *  3. pinned (admin_priority > 0) first, by priority then score
 *  4. casino offers only at positions 3, 6, 10 of the first 12, then at every 4th position
 *     (never adjacent), ordered among themselves by score
 *  5. 2 exploration slots (positions 5 and 9): offers with < 15 clicks whose score is above the
 *     median, picked with a daily-seeded shuffle
 *  6. everything else by score; never more than 2 consecutive offers from one provider
 *     (relaxed only when a single provider is all that is left)
 *
 * Casino offers that do not fit their slots are left out of the list (never two adjacent).
 */
export function arrangeSection<T>(
  entries: readonly SectionEntry<T>[],
  opts: { seed: string; excludeIds?: ReadonlySet<string> },
): T[] {
  // 1 + 2: exclusion and title dedupe
  const bestByTitle = new Map<string, SectionEntry<T>>();
  for (const e of entries) {
    if (opts.excludeIds?.has(e.id)) continue;
    const key = normalizeTitle(e.title);
    const cur = bestByTitle.get(key);
    if (!cur || byPriority(e, cur) < 0) bestByTitle.set(key, e);
  }
  const unique = [...bestByTitle.values()];

  const pinned = unique.filter((e) => e.priority > 0).sort(byPriority);
  const casino = unique.filter((e) => e.priority <= 0 && e.casino).sort(byScore);
  const regular = unique.filter((e) => e.priority <= 0 && !e.casino).sort(byScore);

  // 5: exploration pool (above-median score among the regular offers, few clicks), daily shuffle
  const med = median(regular.map((e) => e.score));
  const explorePool = shuffled(
    regular.filter((e) => e.clicks < MIN_CLICKS_FOR_OWN_RATE && e.score > med),
    opts.seed,
  );

  const out: SectionEntry<T>[] = [];
  const fits = (e: SectionEntry<T>) => {
    const n = out.length;
    return !(n >= MAX_PROVIDER_RUN && out.slice(n - MAX_PROVIDER_RUN).every((p) => p.provider === e.provider));
  };
  const take = (queue: SectionEntry<T>[], mustFit: boolean): SectionEntry<T> | null => {
    const idx = queue.findIndex((e) => !mustFit || fits(e));
    if (idx < 0) return null;
    return queue.splice(idx, 1)[0] ?? null;
  };
  const removeFrom = (queue: SectionEntry<T>[], e: SectionEntry<T>) => {
    const i = queue.indexOf(e);
    if (i >= 0) queue.splice(i, 1);
  };

  let explored = 0;
  const total = unique.length;
  for (let pos = 1; out.length < total; pos++) {
    let next: SectionEntry<T> | null = null;

    if (pinned.length > 0) {
      next = take(pinned, true) ?? take(pinned, false);
    } else if (isCasinoSlot(pos) && casino.length > 0) {
      next = take(casino, true);
    } else if (EXPLORE_POSITIONS.includes(pos) && explored < EXPLORE_POSITIONS.length && explorePool.length > 0) {
      const picked = take(explorePool, true);
      if (picked) {
        removeFrom(regular, picked);
        explored++;
        next = picked;
      }
    }
    if (!next) {
      next = take(regular, true);
      if (next) removeFrom(explorePool, next);
    }
    if (!next) next = take(regular, false); // only same-provider offers left: relax the run rule
    // Regular offers are exhausted: leftover casino offers are NOT appended. Casino is limited to its
    // slots (never two adjacent), so a catalogue with more casino offers than slots simply shows fewer.
    if (!next) break;
    out.push(next);
  }
  return out.map((e) => e.item);
}

/**
 * Home: Games first, then Apps without anything Games already shows. Both lists are cut to `limit`.
 * (View all does NOT use this: it arranges one section on its own, without this de-duplication.)
 */
export function buildHomeSections<T>(
  games: readonly SectionEntry<T>[],
  apps: readonly SectionEntry<T>[],
  opts: { gamesSeed: string; appsSeed: string; limit?: number },
): { games: T[]; apps: T[] } {
  const limit = opts.limit ?? HOME_SECTION_LIMIT;
  const gamesOrdered = arrangeSection(games, { seed: opts.gamesSeed });
  const shown = gamesOrdered.slice(0, limit);
  const shownIds = new Set(games.filter((e) => shown.includes(e.item)).map((e) => e.id));
  const appsOrdered = arrangeSection(apps, { seed: opts.appsSeed, excludeIds: shownIds });
  return { games: shown, apps: appsOrdered.slice(0, limit) };
}

/** Daily seed for the exploration shuffle (same for every user of a country on a given day). */
export function explorationSeed(country: string, section: SectionKey, now = new Date()): string {
  return `${country}:${section}:${now.toISOString().slice(0, 10)}`;
}
