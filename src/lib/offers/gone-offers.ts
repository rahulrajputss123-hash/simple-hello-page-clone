/**
 * "Has the network stopped sending this offer?" (pure, no I/O).
 *
 * Every feed refresh updates offers.last_seen_at for offers the network still returns (at most 6 h
 * behind). An offer is GONE when its last_seen_at is more than OFFER_GONE_AFTER_MS (3 days) older than the
 * NEWEST last_seen_at of the same provider. Comparing with the provider (not with "now") means a
 * provider outage or a stopped cron never hides everything: the newest value stops moving too.
 *
 * Gone offers are only HIDDEN (feed + offer tasks). offers.is_active is NOT changed, because the
 * postback handlers reject inactive offers and a user who started before the offer closed must still be
 * paid. If the network sends the offer again, it shows again automatically.
 */
export const OFFER_GONE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
/** Admin-only early warning: not sent for this long (users still see the offer until it is "gone"). */
export const OFFER_WARN_AFTER_MS = 24 * 60 * 60 * 1000;

export type SeenOffer = {
  source?: string | null;
  provider_id?: string | null;
  last_seen_at?: string | null;
};

/** How far this offer is behind its provider's newest offer (ms); 0 when it cannot be judged. */
export function offerUnseenMs(offer: SeenOffer, providerLatest: ReadonlyMap<string, number>): number {
  // Manual (admin-created) offers never come from a feed.
  if (offer.source !== "network" || !offer.provider_id || !offer.last_seen_at) return 0;
  const latest = providerLatest.get(offer.provider_id);
  if (latest === undefined) return 0; // unknown -> keep showing
  const seen = Date.parse(offer.last_seen_at);
  if (!Number.isFinite(seen)) return 0;
  return Math.max(0, latest - seen);
}

export function isOfferGone(offer: SeenOffer, providerLatest: ReadonlyMap<string, number>): boolean {
  return offerUnseenMs(offer, providerLatest) > OFFER_GONE_AFTER_MS;
}

export type OfferNetworkState = "ok" | "warning" | "gone";

/** For the admin list: "warning" = check it yourself, "gone" = already hidden from users. */
export function offerNetworkState(offer: SeenOffer, providerLatest: ReadonlyMap<string, number>): OfferNetworkState {
  const unseen = offerUnseenMs(offer, providerLatest);
  if (unseen > OFFER_GONE_AFTER_MS) return "gone";
  return unseen > OFFER_WARN_AFTER_MS ? "warning" : "ok";
}

/**
 * Offers to keep from one fetched feed: the first `max`, plus any offer beyond the cap that has an
 * active offer task (otherwise a live task offer would look "gone" just because it ranks low).
 */
export function limitKeepingPinned<T extends { externalOfferId: string }>(
  fetched: T[],
  max: number,
  pinned: ReadonlySet<string>,
): T[] {
  const limited = fetched.slice(0, max);
  if (pinned.size === 0 || fetched.length <= max) return limited;
  return [...limited, ...fetched.slice(max).filter((o) => pinned.has(o.externalOfferId))];
}
