/**
 * Phase E equivalence: the old per-request pipeline (assemble -> hidden filter -> home slice ->
 * platform filter -> claim enrichment -> Revtoo replacement -> network tag hiding) must give the
 * same visible list, order and claim_status as snapshot + personalizeFeed().
 *
 * Pure fixtures, no DB. The "legacy" functions below are copies of the pre-Phase-E code.
 */
import { describe, it, expect } from "vitest";
import type { FeaturedOffer } from "../feed-cache.server";
import {
  networkBucket,
  personalizeFeed,
  type SnapshotOffer,
  type UserClaimRow,
} from "../feed-personalize.server";
import { filterOffersByPlatform } from "../platform.server";

const REVTOO = "REVTOO_USER_ID_PLACEHOLDER";
const USER = "user-123";

type Legacy = FeaturedOffer & { _pushToBottom?: boolean | null; _tagsManual?: boolean };

function offer(id: string, over: Partial<Legacy> = {}): Legacy {
  return {
    id,
    external_offer_id: null,
    title: `Offer ${id}`,
    description: "desc",
    requirements: "",
    not_allowed: "",
    icon: "gift",
    image_url: `https://img.example/${id}.png`,
    reward_amount: 1,
    display_price: null,
    display_percent: null,
    click_url: `https://click.example/${id}`,
    source: "network",
    provider_id: "p1",
    provider_slug: "ogads",
    provider_name: "OGAds",
    devices: [],
    is_limited_deal: false,
    deal_group_id: null,
    actual_cost: null,
    payout_percentage: 110,
    max_payout_cap: null,
    payout_mode: "auto_postback",
    category: null,
    tags: ["Hot"],
    _pushToBottom: null,
    ...over,
  };
}

// ---------------- legacy (pre-Phase-E) code, copied ----------------
function legacySimpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash) / 2147483647;
}
function legacySeededShuffle<T>(array: T[], seed: string): T[] {
  const arr = [...array];
  const random = (max: number) => {
    seed = String(legacySimpleHash(seed) * 9999999);
    return Math.floor(legacySimpleHash(seed) * max);
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}
const isCasino = (o: { title: string }) => o.title.toLowerCase().includes("casino");
const hasValidImage = (u: string | null) => !!u && u.trim().length > 0 && /^https?:\/\//i.test(u.trim());

function legacyAssemble(manual: Legacy[], network: Legacy[], seed: string): FeaturedOffer[] {
  const shuffled = legacySeededShuffle(network, seed);
  const r: Legacy[] = [];
  const b: Legacy[] = [];
  const n: Legacy[] = [];
  for (const o of shuffled) {
    const p = o._pushToBottom;
    const bottom = p === true || (p === null && isCasino(o));
    if (!hasValidImage(o.image_url)) n.push(o);
    else if (bottom) b.push(o);
    else r.push(o);
  }
  const combined = [...manual, ...r, ...b, ...n].map((o) => ({ ...o }));
  for (const o of combined) {
    delete o._tagsManual;
    delete o._pushToBottom;
  }
  return combined;
}

function legacyHidden(offers: FeaturedOffer[], claims: UserClaimRow[]): FeaturedOffer[] {
  const nonRejected = claims.filter((c) => c.status !== "rejected");
  const approved = new Set<string>();
  const byGroup = new Map<string, Set<string>>();
  for (const c of nonRejected) {
    if (c.status === "approved") approved.add(c.offer_id);
    const g = c.offers?.deal_group_id ?? null;
    if (g) {
      if (!byGroup.has(g)) byGroup.set(g, new Set());
      byGroup.get(g)!.add(c.offer_id);
    }
  }
  if (!approved.size && !byGroup.size) return offers;
  return offers.filter((o) => {
    if (approved.has(o.id)) return false;
    if (o.deal_group_id) {
      const s = byGroup.get(o.deal_group_id);
      if (s && [...s].some((id) => id !== o.id)) return false;
    }
    return true;
  });
}

function legacyEnrich(offers: FeaturedOffer[], userId: string | null, claims: UserClaimRow[]) {
  if (!userId || offers.length === 0) return offers;
  const ids = new Set(offers.map((o) => o.id));
  const pr: Record<string, number> = { approved: 4, pending: 3, started: 2, rejected: 1 };
  const best = new Map<string, { status: string; reject_reason: string | null }>();
  for (const c of claims.filter((c) => ids.has(c.offer_id))) {
    const e = best.get(c.offer_id);
    const cur = pr[c.status] ?? 0;
    const ep = e ? (pr[e.status] ?? 0) : -1;
    if (cur > ep) best.set(c.offer_id, { status: c.status, reject_reason: c.reject_reason });
  }
  return offers.map((o) => {
    const c = best.get(o.id);
    return {
      ...o,
      claim_status: (c?.status ?? null) as FeaturedOffer["claim_status"],
      claim_reject_reason: c?.reject_reason ?? null,
    };
  });
}

function legacyFeed(
  manual: Legacy[],
  network: Legacy[],
  o: {
    seed: string;
    scope: "home" | "all";
    slots: number;
    platform: "android" | "ios" | "web" | null;
    userId: string | null;
    claims: UserClaimRow[];
    showTags: boolean;
  },
): FeaturedOffer[] {
  let offers = legacyAssemble(manual, network, o.seed);
  if (o.userId) offers = legacyHidden(offers, o.claims);
  if (o.scope === "home") offers = offers.slice(0, o.slots);
  if (o.platform && o.platform !== "web") offers = filterOffersByPlatform(offers, o.platform);
  else if (o.platform === "web")
    offers = offers.filter((x) => !x.devices || x.devices.length === 0 || x.devices.includes("web"));
  offers = legacyEnrich(offers, o.userId, o.claims);
  if (o.userId) {
    const uid = o.userId;
    offers = offers.map((x) =>
      x.click_url && x.click_url.includes(REVTOO) ? { ...x, click_url: x.click_url.split(REVTOO).join(uid) } : x,
    );
  }
  if (!o.showTags) offers = offers.map((x) => (x.source === "network" ? { ...x, tags: [] } : x));
  return offers;
}
// ---------------- end legacy ----------------

/** Snapshot the way buildFeaturedSnapshotOffers stores it (pre-shuffle, _k buckets, no _ fields). */
function toSnapshot(manual: Legacy[], network: Legacy[]): SnapshotOffer[] {
  const strip = (o: Legacy) => {
    const c = { ...o };
    delete c._tagsManual;
    delete c._pushToBottom;
    return c;
  };
  return [
    ...manual.map((o) => ({ ...strip(o), _k: "m" as const })),
    ...network.map((o) => ({
      ...strip(o),
      _k: networkBucket(hasValidImage(o.image_url), o._pushToBottom, () => isCasino(o)),
    })),
  ];
}

const manual: Legacy[] = [
  offer("m1", { source: "manual", provider_slug: null, _tagsManual: true, tags: ["Easy"] }),
  offer("m2", { source: "manual", provider_slug: null, devices: ["android"] }),
];
const network: Legacy[] = [
  offer("approved1"), // approved claim -> hidden
  offer("dealA", { deal_group_id: "G1", is_limited_deal: true }), // claimed (pending) -> shown
  offer("dealB", { deal_group_id: "G1", is_limited_deal: true }), // sibling -> hidden
  offer("rejected1"), // rejected claim -> shown with status + reason
  offer("multi1"), // rejected (newer) + started (older) -> started
  offer("revtoo1", { provider_slug: "revtoo", click_url: `https://revtoo.example/c?uid=${REVTOO}&x=${REVTOO}` }),
  offer("android1", { devices: ["android"] }),
  offer("ios1", { devices: ["ios"] }),
  offer("web1", { devices: ["web"] }),
  offer("all1", { devices: ["All"] }),
  offer("noimg1", { image_url: null, icon: "gift" }),
  offer("casino1", { title: "Mega Casino Spins" }), // null push + casino -> bottom
  offer("bottom1", { _pushToBottom: true }),
  offer("forcedTop", { title: "Casino but allowed", _pushToBottom: false }),
  offer("plain1"),
  offer("plain2"),
  offer("plain3", { devices: ["android", "ios"] }),
];
const claims: UserClaimRow[] = [
  // newest first, like `.order("created_at", { ascending: false })`
  { offer_id: "multi1", status: "rejected", reject_reason: "dup", created_at: "2026-12-10", offers: { deal_group_id: null } },
  { offer_id: "rejected1", status: "rejected", reject_reason: "bad proof", created_at: "2026-12-09", offers: { deal_group_id: null } },
  { offer_id: "dealA", status: "pending", reject_reason: null, created_at: "2026-12-08", offers: { deal_group_id: "G1" } },
  { offer_id: "approved1", status: "approved", reject_reason: null, created_at: "2026-12-07", offers: { deal_group_id: null } },
  { offer_id: "multi1", status: "started", reject_reason: null, created_at: "2026-12-01", offers: { deal_group_id: null } },
  { offer_id: "not-in-feed", status: "approved", reject_reason: null, created_at: "2026-11-01", offers: { deal_group_id: null } },
];

const seeds = [`${USER}:2026-12-19`, "1.2.3.4:2026-12-19", "anonymous:2026-01-01", "x:2027-03-05"];
const platforms = ["android", "ios", "web", null] as const;
const scopes = ["home", "all"] as const;

describe("feed snapshot pipeline equals the legacy pipeline", () => {
  const snapshot = toSnapshot(manual, network);
  const frozen = JSON.stringify(snapshot);

  for (const seed of seeds)
    for (const platform of platforms)
      for (const scope of scopes)
        for (const userId of [USER, null])
          for (const showTags of [false, true])
            it(`seed=${seed} platform=${platform} scope=${scope} user=${!!userId} tags=${showTags}`, () => {
              const opts = { seed, scope, slots: 8, platform, userId, claims, showTags };
              const expected = legacyFeed(manual, network, opts);
              const actual = personalizeFeed(snapshot, {
                seed,
                scope,
                featuredSlots: 8,
                platform,
                userId,
                claims,
                revtooPlaceholder: REVTOO,
                showNetworkOfferTags: showTags,
              });
              expect(actual.map((o) => o.id)).toEqual(expected.map((o) => o.id));
              expect(actual).toEqual(expected);
            });

  it("hides approved and limited-deal siblings, keeps rejected with status, picks best claim, replaces Revtoo", () => {
    const out = personalizeFeed(snapshot, {
      seed: seeds[0]!,
      scope: "all",
      featuredSlots: 8,
      platform: null,
      userId: USER,
      claims,
      revtooPlaceholder: REVTOO,
      showNetworkOfferTags: false,
    });
    const byId = new Map(out.map((o) => [o.id, o]));
    expect(byId.has("approved1")).toBe(false);
    expect(byId.has("dealB")).toBe(false);
    expect(byId.get("dealA")?.claim_status).toBe("pending");
    expect(byId.get("rejected1")?.claim_status).toBe("rejected");
    expect(byId.get("rejected1")?.claim_reject_reason).toBe("bad proof");
    expect(byId.get("multi1")?.claim_status).toBe("started");
    expect(byId.get("revtoo1")?.click_url).toBe(`https://revtoo.example/c?uid=${USER}&x=${USER}`);
    expect(byId.get("plain1")?.claim_status).toBeNull();
    expect(out.every((o) => !("_k" in o))).toBe(true);
    // Manual first, then image offers, casino/bottom, then no-image last.
    expect(out[0]?.id).toBe("m1");
    expect(out[out.length - 1]?.id).toBe("noimg1");
  });

  it("platform filter: android/ios/web", () => {
    const ids = (platform: "android" | "ios" | "web") =>
      personalizeFeed(snapshot, {
        seed: seeds[1]!,
        scope: "all",
        featuredSlots: 8,
        platform,
        userId: null,
        claims: [],
        revtooPlaceholder: REVTOO,
        showNetworkOfferTags: true,
      }).map((o) => o.id);
    expect(ids("android")).toContain("android1");
    expect(ids("android")).toContain("all1");
    expect(ids("android")).not.toContain("ios1");
    expect(ids("ios")).toContain("ios1");
    expect(ids("ios")).not.toContain("android1");
    expect(ids("web")).toContain("web1");
    expect(ids("web")).not.toContain("android1");
    expect(ids("web")).not.toContain("all1"); // same as legacy web rule ("All" is not "web")
  });

  it("never mutates the snapshot objects", () => {
    expect(JSON.stringify(snapshot)).toBe(frozen);
  });
});
