/**
 * Pure (no DB) helpers for the Featured Offers read path.
 *
 * A per-country snapshot holds the non-user-specific list in PRE-SHUFFLE order. Each item carries
 * `_k`, the ordering bucket it would land in:
 *   "m" manual featured, "r" network with image, "b" network pushed to bottom (casino) with image,
 *   "n" network without image.
 * personalizeFeed() applies the per-user seeded shuffle, hidden-offer rules, home slicing, platform
 * filter, claim status, Revtoo placeholder replacement and network-tag hiding without mutating
 * the snapshot objects.
 */
import type { FeaturedOffer } from "./feed-cache.server";
import {
  arrangeSection,
  explorationSeed,
  HOME_SECTION_LIMIT,
  type OfferRank,
  type SectionEntry,
  type SectionKey,
} from "./section-ranking";

export type SnapshotBucket = "m" | "r" | "b" | "n";
/**
 * `_r` (only present when the offer is eligible for the Games and/or Apps section) holds the
 * section scores computed when the snapshot was built. It never reaches the client.
 */
export type SnapshotOffer = FeaturedOffer & { _k: SnapshotBucket; _r?: OfferRank };

/** Row shape of `offer_claims` + embedded `offers(deal_group_id)`, ordered newest first. */
export type UserClaimRow = {
  offer_id: string;
  status: string;
  reject_reason: string | null;
  created_at?: string | null;
  offers: { deal_group_id?: string | null } | null;
};

export type Platform = "android" | "ios" | "web" | null | undefined;

/** Simple hash for seeded shuffling: string seed -> number in [0, 1]. */
function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash) / 2147483647;
}

/** Seeded Fisher-Yates shuffle. Seed format: userId (or IP) + ":" + YYYY-MM-DD. Does not mutate. */
export function seededShuffle<T>(array: T[], seed: string): T[] {
  const arr = [...array];
  const random = (max: number) => {
    seed = String(simpleHash(seed) * 9999999);
    return Math.floor(simpleHash(seed) * max);
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = random(i + 1);
    const tmp = arr[i] as T;
    arr[i] = arr[j] as T;
    arr[j] = tmp;
  }
  return arr;
}

/** Same seed the feed has always used. */
export function feedShuffleSeed(userId: string | null | undefined, ip: string | null | undefined, now = new Date()) {
  return (userId || ip || "anonymous") + ":" + now.toISOString().split("T")[0];
}

/**
 * Bucket for a network offer — the same rule the feed used after the shuffle:
 * no image -> "n"; push_to_bottom true, or null + casino keywords -> "b"; else "r".
 */
export function networkBucket(
  hasImage: boolean,
  pushToBottom: boolean | null | undefined,
  isCasino: () => boolean,
): SnapshotBucket {
  if (!hasImage) return "n";
  const bottom = pushToBottom === true || (pushToBottom === null && isCasino());
  return bottom ? "b" : "r";
}

/**
 * Order a snapshot for one user: manual first (stored order), then the network offers shuffled
 * with `seed` and grouped r, b, n (shuffled order kept inside each group).
 */
export function orderSnapshot(snapshot: readonly SnapshotOffer[], seed: string): SnapshotOffer[] {
  const manual: SnapshotOffer[] = [];
  const network: SnapshotOffer[] = [];
  for (const o of snapshot) (o._k === "m" ? manual : network).push(o);
  const r: SnapshotOffer[] = [];
  const b: SnapshotOffer[] = [];
  const n: SnapshotOffer[] = [];
  for (const o of seededShuffle(network, seed)) {
    if (o._k === "r") r.push(o);
    else if (o._k === "b") b.push(o);
    else n.push(o);
  }
  return manual.concat(r, b, n);
}

/** Platform rule: android/ios match filterOffersByPlatform; web keeps empty-device or "web" offers. */
function supportsPlatform(devices: string[] | null | undefined, platform: Platform): boolean {
  if (!platform) return true;
  if (platform === "web") return !devices || devices.length === 0 || devices.includes("web");
  if (!devices || devices.length === 0) return true;
  if (devices.some((d) => d.toLowerCase() === "all")) return true;
  return devices.includes(platform);
}

const STATUS_PRIORITY: Record<string, number> = { approved: 4, pending: 3, started: 2, rejected: 1 };

type ClaimIndex = {
  approved: Set<string>;
  claimedIdsByGroup: Map<string, Set<string>>;
  best: Map<string, { status: string; reject_reason: string | null }>;
};

/** Derive hidden-offer rules AND best claim per offer from one claims query (newest first). */
export function buildClaimIndex(claims: readonly UserClaimRow[]): ClaimIndex {
  const approved = new Set<string>();
  const claimedIdsByGroup = new Map<string, Set<string>>();
  const best = new Map<string, { status: string; reject_reason: string | null }>();
  for (const c of claims) {
    // Hidden rules use non-rejected claims only (same as filterUserHiddenOffers).
    if (c.status !== "rejected") {
      if (c.status === "approved") approved.add(c.offer_id);
      const group = c.offers?.deal_group_id ?? null;
      if (group) {
        let set = claimedIdsByGroup.get(group);
        if (!set) claimedIdsByGroup.set(group, (set = new Set()));
        set.add(c.offer_id);
      }
    }
    // Best claim: approved > pending > started > rejected; first seen wins ties (newest first).
    const existing = best.get(c.offer_id);
    const current = STATUS_PRIORITY[c.status] ?? 0;
    const existingPriority = existing ? (STATUS_PRIORITY[existing.status] ?? 0) : -1;
    if (current > existingPriority) best.set(c.offer_id, { status: c.status, reject_reason: c.reject_reason });
  }
  return { approved, claimedIdsByGroup, best };
}

function isHidden(o: FeaturedOffer, idx: ClaimIndex): boolean {
  if (idx.approved.has(o.id)) return true;
  if (o.deal_group_id) {
    const claimedInGroup = idx.claimedIdsByGroup.get(o.deal_group_id);
    if (claimedInGroup) {
      for (const id of claimedInGroup) if (id !== o.id) return true;
    }
  }
  return false;
}

export type PersonalizeOptions = {
  seed: string;
  scope: "home" | "all";
  featuredSlots: number;
  platform: Platform;
  userId: string | null | undefined;
  claims: readonly UserClaimRow[];
  revtooPlaceholder: string;
  showNetworkOfferTags: boolean;
};

/** Snapshot item -> what the client gets (internal `_k` / `_r` dropped, user-specific fields filled). */
function toPublicOffer(item: SnapshotOffer, opts: PersonalizeOptions, idx: ClaimIndex | null): FeaturedOffer {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { _k, _r, ...rest } = item;
  const offer: FeaturedOffer = { ...rest };
  const userId = opts.userId || null;
  if (userId && idx) {
    const claim = idx.best.get(offer.id);
    offer.claim_status = (claim?.status ?? null) as NonNullable<FeaturedOffer["claim_status"]> | null;
    offer.claim_reject_reason = claim?.reject_reason ?? null;
    if (offer.click_url && offer.click_url.includes(opts.revtooPlaceholder)) {
      offer.click_url = offer.click_url.split(opts.revtooPlaceholder).join(userId);
    }
  }
  if (!opts.showNetworkOfferTags && offer.source === "network") offer.tags = [];
  return offer;
}

/**
 * Build one user's feed from a snapshot. Order of rules is the same as before:
 * shuffle/order -> hidden offers -> home slice -> platform -> claim status -> Revtoo -> tag hiding.
 * Returns new objects; snapshot items are never mutated.
 */
export function personalizeFeed(snapshot: readonly SnapshotOffer[], opts: PersonalizeOptions): FeaturedOffer[] {
  const ordered = orderSnapshot(snapshot, opts.seed);
  const userId = opts.userId || null;
  const idx = userId ? buildClaimIndex(opts.claims) : null;
  const applyHidden = !!idx && (idx.approved.size > 0 || idx.claimedIdsByGroup.size > 0);
  const limit = opts.scope === "home" ? opts.featuredSlots : Number.POSITIVE_INFINITY;

  const out: FeaturedOffer[] = [];
  let kept = 0;
  for (const item of ordered) {
    if (applyHidden && isHidden(item, idx!)) continue;
    if (kept >= limit) break;
    kept++;
    if (!supportsPlatform(item.devices, opts.platform)) continue;

    out.push(toPublicOffer(item, opts, idx));
  }
  return out;
}

export type SectionsResult = { games: FeaturedOffer[]; apps: FeaturedOffer[] };

/**
 * Games / Apps lists for one user, from the SAME snapshot (no DB access).
 *  - hidden offers (approved claims, claimed deal groups) and the platform filter are applied first,
 *    like the normal feed;
 *  - each section is then ordered by arrangeSection() (pinned, casino slots, exploration, provider runs);
 *  - mode "home": Games is cut to `limit`, then Apps is built WITHOUT the offers Games shows;
 *  - mode "games" / "apps": that one section, complete, no de-duplication ("View all").
 */
export function personalizeSections(
  snapshot: readonly SnapshotOffer[],
  opts: PersonalizeOptions & { country: string; now?: Date },
  mode: "home" | SectionKey,
  limit: number = HOME_SECTION_LIMIT,
): SectionsResult {
  const userId = opts.userId || null;
  const idx = userId ? buildClaimIndex(opts.claims) : null;
  const applyHidden = !!idx && (idx.approved.size > 0 || idx.claimedIdsByGroup.size > 0);
  const now = opts.now ?? new Date();

  const entriesFor = (section: SectionKey): SectionEntry<SnapshotOffer>[] => {
    const entries: SectionEntry<SnapshotOffer>[] = [];
    for (const item of snapshot) {
      const rank = item._r;
      const score = section === "games" ? rank?.g : rank?.a;
      if (!rank || score === undefined) continue;
      if (applyHidden && isHidden(item, idx!)) continue;
      if (!supportsPlatform(item.devices, opts.platform)) continue;
      entries.push({
        item, // converted to the public shape only for the offers that are returned
        id: item.id,
        title: item.title,
        provider: item.provider_slug ?? item.provider_id ?? item.source,
        score,
        clicks: rank.k,
        casino: item.is_casino === true,
        priority: rank.p,
      });
    }
    return entries;
  };

  const gamesSeed = explorationSeed(opts.country, "games", now);
  const appsSeed = explorationSeed(opts.country, "apps", now);

  const publish = (items: SnapshotOffer[]) => items.map((o) => toPublicOffer(o, opts, idx));

  if (mode === "games") return { games: publish(arrangeSection(entriesFor("games"), { seed: gamesSeed })), apps: [] };
  if (mode === "apps") return { games: [], apps: publish(arrangeSection(entriesFor("apps"), { seed: appsSeed })) };

  const games = arrangeSection(entriesFor("games"), { seed: gamesSeed }).slice(0, limit);
  const shown = new Set(games.map((o) => o.id));
  const apps = arrangeSection(entriesFor("apps"), { seed: appsSeed, excludeIds: shown }).slice(0, limit);
  return { games: publish(games), apps: publish(apps) };
}
