import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: vi.fn() } }));

import { personalizeSections, type SnapshotOffer } from "@/lib/offers/feed-personalize.server";

const opts = (over: Record<string, unknown> = {}) => ({
  seed: "s", scope: "all" as const, featuredSlots: 3, platform: "android" as const, userId: "u1", claims: [],
  revtooPlaceholder: "REVTOO_USER", showNetworkOfferTags: false, country: "US", now: new Date("2026-12-26T10:00:00Z"), ...over,
});

function offer(id: string, over: Partial<SnapshotOffer> & { g?: number; a?: number; k?: number; p?: number } = {}): SnapshotOffer {
  const { g, a, k, p, ...rest } = over;
  return {
    id, external_offer_id: id, title: `Title ${id}`, description: "d", requirements: "", not_allowed: "", icon: "", image_url: null,
    reward_amount: 1, display_price: null, display_percent: null, click_url: `https://x/${id}?u=REVTOO_USER`, source: "network",
    provider_id: "p", provider_slug: "gemiad", provider_name: "G", devices: [], is_limited_deal: false, deal_group_id: null,
    actual_cost: null, payout_percentage: 110, max_payout_cap: null, payout_mode: "auto_postback", category: "Games", tags: ["Hot"],
    _k: "r",
    _r: { ...(g !== undefined ? { g } : {}), ...(a !== undefined ? { a } : {}), k: k ?? 100, p: p ?? 0 },
    ...rest,
  } as SnapshotOffer;
}

describe("personalizeSections", () => {
  const snapshot = [
    ...Array.from({ length: 14 }, (_, i) => offer(`g${i}`, { g: 1 - i * 0.05, provider_slug: "abcd"[i % 4]! })),
    ...Array.from({ length: 14 }, (_, i) => offer(`a${i}`, { a: 1 - i * 0.05, category: "App Install", provider_slug: "abcd"[i % 4]! })),
    offer("both", { g: 0.99, a: 0.99, is_casino: true, provider_slug: "kasino" }),
    offer("none", { category: "Deals" }), // no _r: belongs to no section
  ].map((o) => (o.id === "none" ? ({ ...o, _r: undefined } as SnapshotOffer) : o));

  it("returns only section members, never the internal fields, with user fields filled", () => {
    const { games, apps } = personalizeSections(snapshot, opts(), "home", 10);
    expect(games).toHaveLength(10);
    expect(apps).toHaveLength(10);
    for (const o of [...games, ...apps]) {
      expect(o).not.toHaveProperty("_r");
      expect(o).not.toHaveProperty("_k");
      expect(o.claim_status).toBeNull();
      expect(o.tags).toEqual([]); // network tags hidden like the normal feed
    }
    expect(games.some((o) => o.id === "none")).toBe(false);
    expect(apps.some((o) => o.id === "none")).toBe(false);
    expect(games.some((o) => o.is_casino)).toBe(true);
  });

  it("Home: Apps does not repeat what Games shows; View all (single section) is complete", () => {
    const home = personalizeSections(snapshot, opts(), "home", 10);
    const shown = new Set(home.games.map((o) => o.id));
    expect(home.apps.some((o) => shown.has(o.id))).toBe(false);
    const viewAllApps = personalizeSections(snapshot, opts(), "apps").apps;
    expect(viewAllApps).toHaveLength(15); // 14 apps + the casino offer
    expect(viewAllApps.some((o) => o.id === "both")).toBe(true);
    const viewAllGames = personalizeSections(snapshot, opts(), "games").games;
    expect(viewAllGames).toHaveLength(15);
    // same order as the Home Games carousel
    expect(viewAllGames.slice(0, 10).map((o) => o.id)).toEqual(home.games.map((o) => o.id));
  });

  it("applies the platform filter and hides offers the user already completed", () => {
    const snap = [
      offer("web-only", { g: 0.9, devices: ["web"] }),
      offer("ios-only", { g: 0.8, devices: ["ios"] }),
      offer("done", { g: 0.7 }),
      offer("ok", { g: 0.6 }),
    ];
    const claims = [{ offer_id: "done", status: "approved", reject_reason: null, offers: { deal_group_id: null } }];
    const out = personalizeSections(snap, opts({ claims }), "games").games.map((o) => o.id);
    expect(out).toEqual(["ok"]);
  });

  it("an old snapshot without section scores gives empty sections (no crash)", () => {
    const old = [offer("x", {}), offer("y", {})].map((o) => ({ ...o, _r: undefined }) as SnapshotOffer);
    expect(personalizeSections(old, opts(), "home")).toEqual({ games: [], apps: [] });
  });
});
