/**
 * Pure helpers that decide what a feed refresh really has to write (Supabase quota savings).
 *
 *  - Offers: a row is upserted only when a compared field changed, the offer is new, or it is time
 *    for a full touch (the oldest known last_seen_at is older than OFFER_FULL_TOUCH_MS). A full touch
 *    rewrites every row of the refresh, so last_seen_at, description/requirements/not_allowed and
 *    raw_payload (not compared, they are big) are never more than 6 h behind.
 *  - Feed cache: the small `offers` JSON (id/title/reward list) is hashed; same hash = only the
 *    timestamps are updated.
 */
import { createHash } from "node:crypto";

/** A full touch (every row rewritten) happens at most once per 6 hours. */
export const OFFER_FULL_TOUCH_MS = 6 * 60 * 60 * 1000;

/**
 * Compared columns: the short, user-visible ones. description/requirements/not_allowed/raw_payload are
 * NOT compared (reading them back would cost more egress than the write saves); they refresh with the
 * full touch.
 */
export const OFFER_COMPARE_FIELDS = [
  "title",
  "click_url",
  "network_payout",
  "revenue_share",
  "reward_amount",
  "devices",
  "category",
  "icon",
  "is_active",
  "image_url",
  "is_multi_step",
  "is_casino",
] as const;

/** Columns to select from `offers` for the comparison (plus the id used to rebuild the cache list). */
export const OFFER_COMPARE_SELECT = ["id", "last_seen_at", ...OFFER_COMPARE_FIELDS].join(", ");

type Row = Record<string, unknown>;

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = (Array.isArray(a) ? a : []).map(String).sort();
    const y = (Array.isArray(b) ? b : []).map(String).sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  if (typeof a === "number" || typeof b === "number") {
    const x = a == null ? null : Number(a);
    const y = b == null ? null : Number(b);
    if (x === null || y === null) return x === y;
    return Math.abs(x - y) < 1e-6;
  }
  return (a ?? null) === (b ?? null);
}

/**
 * True when `next` (the row we would upsert) differs from `existing` (the stored row) in a compared
 * field. Fields missing from `next` are skipped: they were removed on purpose (admin-locked
 * category / tags / casino flag) and must not trigger a write.
 */
export function offerRowChanged(next: Row, existing: Row): boolean {
  for (const field of OFFER_COMPARE_FIELDS) {
    if (!(field in next)) continue;
    if (!sameValue(next[field], existing[field])) return true;
  }
  return false;
}

export type OfferWritePlan<T extends Row> = {
  /** Rows to upsert (new, changed, or everything on a full touch). */
  toUpsert: T[];
  /** Rows skipped because nothing changed. */
  unchanged: T[];
  /** True when every row is rewritten because the oldest last_seen_at is older than the touch window. */
  fullTouch: boolean;
};

/**
 * Decide which rows to write. `existing` is keyed by external_offer_id and holds the stored columns
 * (OFFER_COMPARE_SELECT). A row with no stored last_seen_at counts as old.
 */
export function planOfferWrites<T extends Row>(
  rows: T[],
  existing: Map<string, Row>,
  now: number = Date.now(),
): OfferWritePlan<T> {
  let fullTouch = false;
  for (const row of rows) {
    const stored = existing.get(String(row["external_offer_id"] ?? ""));
    if (!stored) continue;
    const seen = stored["last_seen_at"] ? new Date(String(stored["last_seen_at"])).getTime() : 0;
    if (!Number.isFinite(seen) || now - seen >= OFFER_FULL_TOUCH_MS) {
      fullTouch = true;
      break;
    }
  }
  if (fullTouch) return { toUpsert: [...rows], unchanged: [], fullTouch };

  const toUpsert: T[] = [];
  const unchanged: T[] = [];
  for (const row of rows) {
    const stored = existing.get(String(row["external_offer_id"] ?? ""));
    if (!stored || offerRowChanged(row, stored)) toUpsert.push(row);
    else unchanged.push(row);
  }
  return { toUpsert, unchanged, fullTouch };
}

/** Stable hash of a JSON value (object keys sorted), used for the cached offers list. */
export function stableHash(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Row)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, val]) => [k, normalize(val)]),
      );
    }
    return v;
  };
  return createHash("sha1").update(JSON.stringify(normalize(value))).digest("hex");
}

/**
 * Availability (offer_country_availability) only has to be written again when something that feeds it
 * may have changed: first sync of this (provider, country), a full touch, any upserted offer row, or
 * a different cached list (offers added/removed).
 */
export function availabilityNeedsWrite(input: {
  firstSync: boolean;
  fullTouch: boolean;
  upsertedCount: number;
  listChanged: boolean;
}): boolean {
  return input.firstSync || input.fullTouch || input.upsertedCount > 0 || input.listChanged;
}
