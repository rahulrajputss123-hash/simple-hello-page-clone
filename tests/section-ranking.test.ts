import { describe, it, expect } from "vitest";
import {
  CASINO_POSITIONS,
  EXPLORE_POSITIONS,
  FIRST_WINDOW,
  HOME_SECTION_RESTRICTED_PROVIDERS,
  arrangeSection,
  buildHomeSections,
  computeSectionScores,
  explorationSeed,
  isCasinoSlot,
  normalizeTitle,
  parseRankStatsPayload,
  sectionEligibility,
  type RankStatsMap,
  type ScoreInput,
  type SectionEntry,
} from "@/lib/offers/section-ranking";

type Item = { id: string; title: string; provider: string; casino: boolean };

function entry(
  id: string,
  over: Partial<{ title: string; provider: string; score: number; clicks: number; casino: boolean; priority: number }> = {},
): SectionEntry<Item> {
  const e = {
    title: over.title ?? `Offer ${id}`,
    provider: over.provider ?? "p" + (Number.parseInt(id.replace(/\D/g, "") || "0", 10) % 7),
    score: over.score ?? 0.5,
    clicks: over.clicks ?? 100,
    casino: over.casino ?? false,
    priority: over.priority ?? 0,
  };
  return { item: { id, title: e.title, provider: e.provider, casino: e.casino }, id, ...e };
}
const ids = (items: Item[]) => items.map((i) => i.id);
const SEED = "IN:games:2026-12-26";

/** n regular offers with distinct descending scores, rotating through `providers`. */
function regulars(n: number, providers = ["a", "b", "c", "d"], over: Partial<{ clicks: number }> = {}) {
  return Array.from({ length: n }, (_, i) =>
    entry(`r${i + 1}`, { score: 1 - i / (n + 1), provider: providers[i % providers.length]!, clicks: over.clicks ?? 100 }),
  );
}
function casinos(n: number) {
  return Array.from({ length: n }, (_, i) =>
    entry(`c${i + 1}`, { score: 0.9 - i * 0.01, provider: "casinoNet" + (i % 3), casino: true, clicks: 100 }),
  );
}

describe("eligibility", () => {
  const base = { provider_slug: "gemiad", category: null as string | null, is_multi_step: false, is_casino: false };
  it("Games: category Games OR multi-step OR casino", () => {
    expect(sectionEligibility({ ...base, category: "Games" })).toEqual({ games: true, apps: false });
    expect(sectionEligibility({ ...base, is_multi_step: true, category: "App Install" })).toEqual({ games: true, apps: false });
    expect(sectionEligibility({ ...base, is_casino: true })).toEqual({ games: true, apps: true });
  });
  it("Apps: not games, not multi-step, category App Install / Trial / NULL", () => {
    expect(sectionEligibility({ ...base, category: "App Install" })).toEqual({ games: false, apps: true });
    expect(sectionEligibility({ ...base, category: "Trial" })).toEqual({ games: false, apps: true });
    expect(sectionEligibility({ ...base, category: null })).toEqual({ games: false, apps: true });
    for (const c of ["Deals", "Survey", "Link Locker", "Shortlink"]) {
      expect(sectionEligibility({ ...base, category: c })).toEqual({ games: false, apps: false });
    }
  });
  it("revtoo is eligible ONLY when the offer is a casino offer", () => {
    expect(HOME_SECTION_RESTRICTED_PROVIDERS).toContain("revtoo");
    const rev = { ...base, provider_slug: "revtoo" };
    expect(sectionEligibility({ ...rev, category: "Games" })).toEqual({ games: false, apps: false });
    expect(sectionEligibility({ ...rev, category: "App Install" })).toEqual({ games: false, apps: false });
    expect(sectionEligibility({ ...rev, is_multi_step: true })).toEqual({ games: false, apps: false });
    expect(sectionEligibility({ ...rev, is_casino: true })).toEqual({ games: true, apps: true });
  });
  it("manual (admin-created) offers are never in Games or Apps, whatever their category or flags", () => {
    for (const extra of [{ category: "Games" }, { category: "App Install" }, { category: null }, { is_multi_step: true }, { is_casino: true }]) {
      expect(sectionEligibility({ ...base, ...extra, source: "manual", provider_slug: null })).toEqual({ games: false, apps: false });
    }
    // the same offer from a network is eligible
    expect(sectionEligibility({ ...base, category: "Games", source: "network" })).toEqual({ games: true, apps: false });
  });
  it("casino offers are removed from both sections in a blocked country", () => {
    expect(sectionEligibility({ ...base, is_casino: true }, true)).toEqual({ games: false, apps: false });
    expect(sectionEligibility({ ...base, is_casino: true, provider_slug: "revtoo" }, true)).toEqual({ games: false, apps: false });
    expect(sectionEligibility({ ...base, category: "Games" }, true)).toEqual({ games: true, apps: false });
  });
});

describe("scores", () => {
  const offers: ScoreInput[] = [
    { id: "g1", provider_slug: "gemiad", category: "Games", is_multi_step: false, is_casino: false, admin_priority: 0, reward_amount: 1 },
    { id: "g2", provider_slug: "gemiad", category: "Games", is_multi_step: false, is_casino: false, admin_priority: 0, reward_amount: 4 },
    { id: "g3", provider_slug: "torox", category: null, is_multi_step: true, is_casino: false, admin_priority: 5, reward_amount: 2 },
    { id: "k1", provider_slug: "affike", category: null, is_multi_step: false, is_casino: true, admin_priority: 0, reward_amount: 3 },
    { id: "a1", provider_slug: "gemiad", category: "App Install", is_multi_step: false, is_casino: false, admin_priority: 0, reward_amount: 1 },
    { id: "v1", provider_slug: "revtoo", category: "Games", is_multi_step: false, is_casino: false, admin_priority: 0, reward_amount: 9 },
  ];

  it("cold start (no stats): finite 0-1 scores, reward is the only differentiator, nothing throws", () => {
    const r = computeSectionScores(offers, new Map(), "US", false);
    for (const id of ["g1", "g2", "g3", "k1"]) {
      const s = r.get(id)!.g!;
      expect(Number.isFinite(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
    expect(r.get("g2")!.g!).toBeGreaterThan(r.get("g1")!.g!); // higher reward wins when all else is equal
    expect(r.get("g3")!.p).toBe(5); // pinned priority carried through
    expect(r.get("v1")!.g).toBeUndefined(); // revtoo non-casino is not eligible
    expect(r.get("a1")!.a).toBeDefined();
    expect(r.get("a1")!.g).toBeUndefined();
  });

  it("manual offers get no section score at all", () => {
    const withManual: ScoreInput[] = [
      ...offers,
      { id: "m1", source: "manual", provider_slug: null, category: "Games", is_multi_step: false, is_casino: false, admin_priority: 9, reward_amount: 5 },
    ];
    const r = computeSectionScores(withManual, new Map(), "US", false);
    expect(r.get("m1")!.g).toBeUndefined();
    expect(r.get("m1")!.a).toBeUndefined();
    expect(r.get("g1")!.g).toBeDefined();
  });

  it("blocked country: casino offers get no section score at all", () => {
    const r = computeSectionScores(offers, new Map(), "IN", true);
    expect(r.get("k1")!.g).toBeUndefined();
    expect(r.get("k1")!.a).toBeUndefined();
    expect(r.get("g1")!.g).toBeDefined();
  });

  it("a better conversion rate beats a higher payout (payout is only a minor term)", () => {
    const stats: RankStatsMap = new Map([
      ["g1|US", { clicks: 200, completions: 60 }], // 30% CR, low reward
      ["g2|US", { clicks: 200, completions: 2 }], // 1% CR, high reward
    ]);
    const r = computeSectionScores(offers, stats, "US", false);
    expect(r.get("g1")!.g!).toBeGreaterThan(r.get("g2")!.g!);
  });

  it("uses country stats from 15 clicks, below that it blends with the global row", () => {
    const only = offers.slice(0, 2);
    // g1: strong globally, no data in the country -> blended = global
    // g2: weak globally, no data in the country
    const globalOnly: RankStatsMap = new Map([
      ["g1|*", { clicks: 300, completions: 90 }],
      ["g2|*", { clicks: 300, completions: 3 }],
    ]);
    const a = computeSectionScores(only, globalOnly, "US", false);
    expect(a.get("g1")!.g!).toBeGreaterThan(a.get("g2")!.g!);
    // g2 has 15+ clicks in the country with a great rate: the country stats now win over its weak global row
    const withLocal: RankStatsMap = new Map([
      ...globalOnly,
      ["g2|US", { clicks: 40, completions: 30 }],
      ["g1|US", { clicks: 40, completions: 1 }],
    ]);
    const b = computeSectionScores(only, withLocal, "US", false);
    expect(b.get("g2")!.g!).toBeGreaterThan(b.get("g1")!.g!);
    expect(b.get("g2")!.k).toBe(40);
  });

  it("parseRankStatsPayload reads the get_offer_rank_stats shape and ignores junk", () => {
    const m = parseRankStatsPayload([["o1", "*", 10, 2], ["o1", "US", 4, 1], ["bad"], null, [1, 2, 3, 4]]);
    expect(m.get("o1|*")).toEqual({ clicks: 10, completions: 2 });
    expect(m.get("o1|US")).toEqual({ clicks: 4, completions: 1 });
    expect(m.size).toBe(2);
    expect(parseRankStatsPayload(null).size).toBe(0);
  });
});

describe("arrangement: pinned offers", () => {
  it("admin_priority > 0 goes first, ordered by priority then score", () => {
    const list = [...regulars(8), entry("p1", { priority: 5, score: 0.1 }), entry("p2", { priority: 9, score: 0.1 })];
    const out = ids(arrangeSection(list, { seed: SEED }).map((i) => i));
    expect(out.slice(0, 2)).toEqual(["p2", "p1"]);
  });
  it("casino slots that fall on pinned positions are skipped, the rest still land", () => {
    const list = [...regulars(20), ...casinos(5), ...["p1", "p2", "p3", "p4", "p5"].map((id, i) => entry(id, { priority: 10 - i, provider: "pin" + i }))];
    const out = arrangeSection(list, { seed: SEED });
    expect(ids(out.slice(0, 5))).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    expect(out[5]!.casino).toBe(true); // position 6
    expect(out[9]!.casino).toBe(true); // position 10
  });
});

describe("arrangement: casino interleaving", () => {
  it("home window: casino offers at positions 3, 6 and 10 only (max 3 in the first 12)", () => {
    const out = arrangeSection([...regulars(30), ...casinos(6)], { seed: SEED });
    const first12 = out.slice(0, FIRST_WINDOW);
    const casinoPositions = first12.map((o, i) => (o.casino ? i + 1 : 0)).filter(Boolean);
    expect(casinoPositions).toEqual([...CASINO_POSITIONS]);
  });
  it("casino offers are ordered among themselves by score", () => {
    const out = arrangeSection([...regulars(30), ...casinos(6)], { seed: SEED });
    expect(ids(out.filter((o) => o.casino).slice(0, 3))).toEqual(["c1", "c2", "c3"]);
  });
  it("View all: after the first 12 a casino offer sits at every 4th position, never two adjacent", () => {
    const out = arrangeSection([...regulars(60), ...casinos(10)], { seed: SEED });
    const pos = out.map((o, i) => (o.casino ? i + 1 : 0)).filter(Boolean);
    expect(pos.slice(0, 3)).toEqual([3, 6, 10]);
    expect(pos.slice(3, 6)).toEqual([16, 20, 24]);
    for (let i = 1; i < pos.length; i++) expect(pos[i]! - pos[i - 1]!).toBeGreaterThan(1);
    expect(isCasinoSlot(16)).toBe(true);
    expect(isCasinoSlot(12)).toBe(false); // inside the window only 3/6/10
  });
  it("fewer casino offers than slots: remaining slots go to regular offers", () => {
    const out = arrangeSection([...regulars(20), ...casinos(1)], { seed: SEED });
    expect(out.filter((o) => o.casino)).toHaveLength(1);
    expect(out[2]!.casino).toBe(true);
  });
  it("more casino offers than slots: the extra ones are left out, casino is never adjacent", () => {
    const out = arrangeSection([...regulars(9), ...casinos(20)], { seed: SEED });
    const pos = out.map((o, i) => (o.casino ? i + 1 : 0)).filter(Boolean);
    for (let i = 1; i < pos.length; i++) expect(pos[i]! - pos[i - 1]!).toBeGreaterThan(1);
    expect(out.filter((o) => !o.casino)).toHaveLength(9); // every regular offer is still there
    expect(out.length).toBeLessThan(29); // some casino offers were left out
    expect(out[out.length - 1]!.casino).toBe(false);
  });
  it("no casino offers at all (e.g. blocked country): plain ranked list", () => {
    const out = arrangeSection(regulars(15), { seed: SEED });
    expect(out.some((o) => o.casino)).toBe(false);
    expect(out).toHaveLength(15);
  });
});

describe("arrangement: exploration slots", () => {
  it("2 of the first 12 slots (5 and 9) hold unproven offers (< 15 clicks) scoring above the median", () => {
    // 40 offers: scores descending; the ones with few clicks are spread across the list
    const list = Array.from({ length: 40 }, (_, i) =>
      entry(`r${i + 1}`, { score: 1 - i / 41, provider: "abcd"[i % 4]!, clicks: i % 3 === 0 ? 3 : 100 }),
    );
    const out = arrangeSection(list, { seed: SEED });
    const med = [...list.map((e) => e.score)].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
    for (const p of EXPLORE_POSITIONS) {
      const got = list.find((e) => e.id === out[p - 1]!.id)!;
      expect(got.clicks).toBeLessThan(15);
      expect(got.score).toBeGreaterThan(med - 1e-9);
    }
  });
  it("is deterministic for a given daily seed and can change with another day", () => {
    const list = Array.from({ length: 60 }, (_, i) => entry(`r${i + 1}`, { score: 1 - i / 61, provider: "abcd"[i % 4]!, clicks: 2 }));
    const a1 = ids(arrangeSection(list, { seed: explorationSeed("US", "games", new Date("2026-12-26T10:00:00Z")) }));
    const a2 = ids(arrangeSection(list, { seed: explorationSeed("US", "games", new Date("2026-12-26T23:00:00Z")) }));
    expect(a1).toEqual(a2);
    const days = new Set(
      [27, 28, 29, 30].map((d) => ids(arrangeSection(list, { seed: explorationSeed("US", "games", new Date(`2026-12-${d}T10:00:00Z`)) })).slice(4, 5).join()),
    );
    expect(days.size).toBeGreaterThan(1);
  });
  it("cold start (everything unproven): still a full list, 2 explorers above the median, rest by score", () => {
    const list = Array.from({ length: 30 }, (_, i) => entry(`r${i + 1}`, { score: 1 - i / 31, provider: "abcd"[i % 4]!, clicks: 0 }));
    const out = arrangeSection(list, { seed: SEED });
    expect(out).toHaveLength(30);
    expect(new Set(ids(out)).size).toBe(30);
    expect(out[0]!.id).toBe("r1");
  });
  it("no unproven offers: no exploration, plain score order in those slots", () => {
    const list = regulars(20, ["a", "b", "c", "d"], { clicks: 500 });
    const out = arrangeSection(list, { seed: SEED });
    expect(ids(out.slice(0, 12))).toEqual(list.slice(0, 12).map((e) => e.id));
  });
});

describe("arrangement: duplicate titles", () => {
  it("normalizeTitle strips [GEO] and (tag) noise", () => {
    expect(normalizeTitle("Coin Master [US/CA]")).toBe("coin master");
    expect(normalizeTitle("Coin Master (NEW) ")).toBe("coin master");
    expect(normalizeTitle("COIN-MASTER!")).toBe("coin master");
  });
  it("same game from several networks: only the highest score survives", () => {
    const list = [
      entry("a", { title: "Coin Master [US]", provider: "gemiad", score: 0.4 }),
      entry("b", { title: "Coin Master", provider: "torox", score: 0.9 }),
      entry("c", { title: "coin master (TOP PO)", provider: "affike", score: 0.6 }),
      entry("d", { title: "Other Game", provider: "affike", score: 0.5 }),
    ];
    const out = arrangeSection(list, { seed: SEED });
    expect(ids(out).sort()).toEqual(["b", "d"]);
  });
  it("a pinned copy beats a higher-scoring unpinned copy", () => {
    const list = [
      entry("a", { title: "Game X", provider: "gemiad", score: 0.9 }),
      entry("b", { title: "Game X [DE]", provider: "torox", score: 0.1, priority: 3 }),
    ];
    expect(ids(arrangeSection(list, { seed: SEED }))).toEqual(["b"]);
  });
});

describe("arrangement: provider run length", () => {
  it("never more than 2 consecutive offers from the same provider", () => {
    // 12 offers from one provider with the best scores, 8 from others
    const list = [
      ...Array.from({ length: 12 }, (_, i) => entry(`x${i}`, { provider: "big", score: 1 - i * 0.01 })),
      ...Array.from({ length: 8 }, (_, i) => entry(`y${i}`, { provider: "o" + (i % 3), score: 0.5 - i * 0.01 })),
    ];
    const out = arrangeSection(list, { seed: SEED });
    expect(out).toHaveLength(20);
    let run = 1;
    for (let i = 1; i < out.length; i++) {
      run = out[i]!.provider === out[i - 1]!.provider ? run + 1 : 1;
      // the tail may be one provider only when nothing else is left
      if (i < 16) expect(run).toBeLessThanOrEqual(2);
    }
  });
  it("when only one provider is left the list is still completed", () => {
    const list = Array.from({ length: 6 }, (_, i) => entry(`x${i}`, { provider: "only", score: 1 - i * 0.1 }));
    expect(arrangeSection(list, { seed: SEED })).toHaveLength(6);
  });
});

describe("Home sections", () => {
  it("Apps skips offers Games already shows; View all (single section) is not de-duplicated", () => {
    const shared = casinos(3); // casino offers are eligible for both sections
    const games = [...regulars(20).map((e) => ({ ...e, id: "g" + e.id, item: { ...e.item, id: "g" + e.id } })), ...shared];
    const apps = [...regulars(20).map((e) => ({ ...e, id: "a" + e.id, item: { ...e.item, id: "a" + e.id } })), ...shared];
    const home = buildHomeSections(games, apps, { gamesSeed: SEED, appsSeed: "IN:apps:2026-12-26", limit: 10 });
    const gamesIds = new Set(ids(home.games));
    expect(home.games).toHaveLength(10);
    expect(home.apps).toHaveLength(10);
    expect(home.apps.some((o) => gamesIds.has(o.id))).toBe(false);
    expect(home.games.filter((o) => o.casino).length).toBeGreaterThan(0);
    // View all for Apps alone still contains the shared casino offers
    const viewAll = arrangeSection(apps, { seed: "IN:apps:2026-12-26" });
    expect(ids(viewAll)).toEqual(expect.arrayContaining(["c1", "c2", "c3"]));
    // Home and View all agree on the order of what Games shows
    expect(ids(arrangeSection(games, { seed: SEED }).slice(0, 10))).toEqual(ids(home.games));
  });
});
