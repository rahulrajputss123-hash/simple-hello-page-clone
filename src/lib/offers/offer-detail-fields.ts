/**
 * Pure helpers that turn an offer row into the fields the detail screen shows.
 * Used by getOfferByIdImpl (full, untruncated) and by the per-country snapshot build
 * (truncated, so the detail screen can render straight from the cached feed).
 * No DB access and no imports from server-only modules.
 */

export type OfferStep = {
  label: string;
  usd: number;
};

/**
 * Strip HTML tags and decode entities from text.
 * Converts <br> and <br /> to newlines, decodes common entities, removes other tags.
 */
export function stripHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]*>/g, "")
    .trim();
}

/**
 * Decode HTML entities in text (for Torox eventName and similar fields).
 */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&uuml;/g, "ü")
    .replace(/&egrave;/g, "è")
    .replace(/&eacute;/g, "é")
    .replace(/&agrave;/g, "à")
    .replace(/&aacute;/g, "á")
    .replace(/&#(\d+);/g, (_match, num) => String.fromCharCode(parseInt(num, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Extract step-by-step breakdown from raw_payload for affike, revtoo, torox, and gemiad.
 * Returns null if steps should not be shown (no valid steps, single generic step, etc).
 */
export function extractStepsFromRawPayload(
  providerSlug: string | null,
  rawPayload: unknown,
  offerRewardAmount: number,
  revenueShare: number | null,
  defaultRevenueShare: number,
): OfferStep[] | null {
  if (!rawPayload || typeof rawPayload !== "object") return null;

  const payload = rawPayload as Record<string, unknown>;
  const share = revenueShare ?? defaultRevenueShare;
  const events = payload["events"];
  const conversionEvents = payload["conversionEvents"];

  // torox: events = [{ eventId, orderId, eventName, payout, amount, timeframeMin, timeframeMax }]
  if (providerSlug === "torox" && Array.isArray(events)) {
    const list = events as Array<{ orderId?: number; eventName?: string; payout?: number }>;
    if (list.length === 0) return null;

    const sorted = [...list].sort((a, b) => (a.orderId ?? 0) - (b.orderId ?? 0));
    const steps: OfferStep[] = [];
    for (const event of sorted) {
      const label = decodeHtmlEntities(stripHtml(event.eventName || "")).trim();
      const payout = Number(event.payout) || 0;
      if (!label || payout <= 0) continue;
      steps.push({ label, usd: payout * share });
    }
    return steps.length > 0 ? steps : null;
  }

  // gemiad: events = [{ action: { en }, payout }]
  if (providerSlug === "gemiad" && Array.isArray(events)) {
    const list = events as Array<{ action?: { en?: string }; payout?: string | number }>;
    if (list.length === 0) return null;

    const steps: OfferStep[] = [];
    for (const event of list) {
      const label = stripHtml(event.action?.en || "").trim();
      const payout = Number(event.payout) || 0;
      if (!label || payout <= 0) continue;
      steps.push({ label, usd: payout * share });
    }
    if (steps.length === 1 && steps[0]?.label.toLowerCase() === "complete the offer") return null;
    return steps.length > 0 ? steps : null;
  }

  // affike: conversionEvents = [{ id, action, points }]
  if (providerSlug === "affike" && Array.isArray(conversionEvents)) {
    const list = conversionEvents as Array<{ action?: string; points?: number }>;
    const totalPoints = list.reduce((sum, e) => sum + (Number(e.points) || 0), 0);
    if (totalPoints === 0) return null;

    const steps: OfferStep[] = [];
    for (const event of list) {
      const label = (event.action || "").trim();
      const points = Number(event.points) || 0;
      if (!label || points <= 0) continue;
      steps.push({ label: stripHtml(label), usd: (offerRewardAmount * points) / totalPoints });
    }
    if (steps.length === 1 && steps[0]?.label.toLowerCase() === "complete the offer") return null;
    return steps.length > 0 ? steps : null;
  }

  // revtoo: events = [{ event_id, event_title, event_payout, event_reward, event_description }]
  if (providerSlug === "revtoo" && Array.isArray(events)) {
    const list = events as Array<{ event_title?: string; event_payout?: number }>;
    const steps: OfferStep[] = [];
    for (const event of list) {
      const label = (event.event_title || "").trim();
      const payout = Number(event.event_payout) || 0;
      if (!label || payout <= 0) continue;
      steps.push({ label: stripHtml(label), usd: payout * share });
    }
    if (steps.length === 1 && steps[0]?.label.toLowerCase() === "complete the offer") return null;
    return steps.length > 0 ? steps : null;
  }

  return null;
}

/** Difficulty level from raw_payload (adswedmedia only). */
export function extractDifficulty(providerSlug: string | null, rawPayload: unknown): string | undefined {
  if (providerSlug !== "adswedmedia" || !rawPayload || typeof rawPayload !== "object") return undefined;
  const level = (rawPayload as Record<string, unknown>)["level"];
  return typeof level === "string" && level.trim() ? level.trim() : undefined;
}

/** Limits for detail fields stored in the per-country feed snapshot. */
export const SNAPSHOT_DETAIL_LIMITS = {
  description: 600,
  requirements: 600,
  notAllowed: 400,
  stepLabel: 120,
  steps: 10,
} as const;

function cap(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  return { text: text.slice(0, max - 1).trimEnd() + "…", cut: true };
}

export type SnapshotDetailInput = {
  providerSlug: string | null;
  rawPayload: unknown;
  rewardAmount: number;
  revenueShare: number | null;
  defaultRevenueShare: number;
  description: string | null | undefined;
  requirements: string | null | undefined;
  notAllowed: string | null | undefined;
};

export type SnapshotDetailFields = {
  description: string;
  requirements: string;
  not_allowed: string;
  steps?: OfferStep[];
  difficulty?: string;
  /**
   * true  -> the detail screen can render from the feed item exactly as getOfferById would.
   * false -> something was cut (text over the limit, more than 10 steps, or a long step label);
   *          the detail screen must fall back to getOfferById for the full text.
   */
  has_detail: boolean;
};

/**
 * Detail fields for one snapshot item: HTML stripped (same as getOfferById), then capped.
 * raw_payload is only read here and never returned.
 */
export function buildSnapshotDetailFields(input: SnapshotDetailInput): SnapshotDetailFields {
  const L = SNAPSHOT_DETAIL_LIMITS;
  const description = cap(stripHtml(input.description ?? ""), L.description);
  const requirements = cap(stripHtml(input.requirements ?? ""), L.requirements);
  const notAllowed = cap(stripHtml(input.notAllowed ?? ""), L.notAllowed);

  const allSteps =
    extractStepsFromRawPayload(
      input.providerSlug,
      input.rawPayload,
      input.rewardAmount,
      input.revenueShare,
      input.defaultRevenueShare,
    ) ?? [];
  let stepsCut = allSteps.length > L.steps;
  const steps = allSteps.slice(0, L.steps).map((s) => {
    const label = cap(s.label, L.stepLabel);
    if (label.cut) stepsCut = true;
    return { label: label.text, usd: s.usd };
  });

  const out: SnapshotDetailFields = {
    description: description.text,
    requirements: requirements.text,
    not_allowed: notAllowed.text,
    has_detail: !(description.cut || requirements.cut || notAllowed.cut || stepsCut),
  };
  if (steps.length > 0) out.steps = steps;
  const difficulty = extractDifficulty(input.providerSlug, input.rawPayload);
  if (difficulty) out.difficulty = difficulty;
  return out;
}
