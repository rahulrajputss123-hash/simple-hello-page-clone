import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { hasUnresolvedPlaceholder, resolveOfferClickUrl } from "@/lib/offers/click-url";
import { REVTOO_USER_ID_PLACEHOLDER, TOROX_CLICK_URL_SENTINEL } from "@/lib/offers/constants";

const USER = "11111111-2222-3333-4444-555555555555";

/** One realistic stored click_url per provider (shapes taken from the production offers table). */
const CASES: Array<{
  provider: string;
  url: string | null;
  external?: string;
  expect: (url: string) => void;
}> = [
  {
    provider: "gemiad",
    url: "https://gemiwall.com/c/abc123?sub1=[USER_ID]&aff=9",
    expect: (u) => expect(new URL(u).searchParams.get("sub1")).toBe(USER),
  },
  {
    provider: "adswedmedia",
    url: "https://adswedmedia.com/click/xyz?s=USER_ID_HERE",
    expect: (u) => expect(new URL(u).searchParams.get("s")).toBe(USER),
  },
  {
    provider: "revtoo",
    url: `https://revtoo.com/go/42?uid=${REVTOO_USER_ID_PLACEHOLDER}`,
    expect: (u) => expect(new URL(u).searchParams.get("uid")).toBe(USER),
  },
  {
    provider: "adbluemedia",
    url: "https://adbluemedia.com/offer/77?x=1",
    expect: (u) => expect(new URL(u).searchParams.get("s1")).toBe(USER),
  },
  {
    provider: "ogads",
    url: "https://ogads.example/o/55",
    expect: (u) => expect(new URL(u).searchParams.get("aff_sub4")).toBe(USER),
  },
  {
    provider: "affike",
    url: null, // Affike has no stored URL: built from the external id
    external: "AFF-9",
    expect: (u) => {
      expect(u).toBe(`https://affike.com/track/click?offer_id=AFF-9&click_id=${USER}`);
    },
  },
  {
    provider: "cpalead",
    url: "https://track.cpalead.example/c/1",
    expect: (u) => {
      expect(new URL(u).searchParams.get("subid")).toBe(USER);
      expect(new URL(u).searchParams.get("subid2")).toBe("feed");
    },
  },
  {
    provider: "playtime",
    url: "https://tracking.example.com/track/oa/1/ID?clickId={clickId}&gaid=&sub1=",
    expect: (u) => expect(new URL(u).searchParams.get("clickId")).toBe(USER),
  },
];

describe("resolveOfferClickUrl: every provider gets a per-user link", () => {
  for (const c of CASES) {
    it(`${c.provider}: user id is in the final link, no placeholder left`, () => {
      const r = resolveOfferClickUrl({ click_url: c.url, provider_slug: c.provider, external_offer_id: c.external ?? null, userId: USER });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(hasUnresolvedPlaceholder(r.url)).toBe(false);
      expect(r.url).not.toContain("[USER_ID]");
      c.expect(r.url);
    });

    it(`${c.provider}: no signed-in user -> error, nothing to open`, () => {
      for (const userId of [null, undefined, "", "   "]) {
        const r = resolveOfferClickUrl({ click_url: c.url, provider_slug: c.provider, external_offer_id: c.external ?? null, userId });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe("no_user");
      }
    });
  }

  it("quest / survey-task tokens never make an offer link", () => {
    for (const token of ["q_abcdef", "st_abcdef"]) {
      const r = resolveOfferClickUrl({ click_url: "https://gemiwall.com/c/1?sub1=[USER_ID]", provider_slug: "gemiad", userId: token });
      expect(r.ok).toBe(false);
    }
  });
});

describe("resolveOfferClickUrl: refuses broken links", () => {
  it("GemiAd link whose placeholder is not in the URL is not opened (user would not be tracked)", () => {
    const r = resolveOfferClickUrl({ click_url: "https://gemiwall.com/c/abc123?aff=9", provider_slug: "gemiad", userId: USER });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("user_not_in_url");
  });

  it("Torox sentinel is not an openable URL here (the Torox server flow handles it)", () => {
    const r = resolveOfferClickUrl({ click_url: `${TOROX_CLICK_URL_SENTINEL}123`, provider_slug: "torox", userId: USER });
    expect(r.ok).toBe(false);
  });

  it("missing URL is an error (except Affike), non-http(s) is an error", () => {
    expect(resolveOfferClickUrl({ click_url: null, provider_slug: "gemiad", userId: USER })).toMatchObject({ ok: false, reason: "no_url" });
    expect(resolveOfferClickUrl({ click_url: "  ", provider_slug: "revtoo", userId: USER })).toMatchObject({ ok: false, reason: "no_url" });
    expect(resolveOfferClickUrl({ click_url: "javascript:alert(1)", provider_slug: "other", userId: USER }).ok).toBe(false);
    expect(resolveOfferClickUrl({ click_url: "not a url", provider_slug: "other", userId: USER }).ok).toBe(false);
  });

  it("a provider we do not special-case passes through unchanged, but placeholders still block it", () => {
    expect(resolveOfferClickUrl({ click_url: "https://example.com/o?a=1", provider_slug: "someprovider", userId: USER })).toEqual({
      ok: true,
      url: "https://example.com/o?a=1",
    });
    const bad = resolveOfferClickUrl({ click_url: "https://example.com/o?u=[USER_ID]", provider_slug: "someprovider", userId: USER });
    // appendAffSub4 does not touch unknown providers, so the literal placeholder would reach the network
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toBe("unresolved_placeholder");
  });

  it("placeholder detection", () => {
    for (const u of ["https://x/?a=[USER_ID]", "https://x/?a=USER_ID_HERE", `https://x/?a=${REVTOO_USER_ID_PLACEHOLDER}`, "https://x/?a={clickId}", "https://x/?a=%7BclickId%7D"]) {
      expect(hasUnresolvedPlaceholder(u)).toBe(true);
    }
    expect(hasUnresolvedPlaceholder(`https://x/?a=${USER}`)).toBe(false);
  });
});

describe("no code path opens a raw offer click_url", () => {
  const files = [
    "src/components/OfferDetailsView.tsx",
    "src/lib/offers/useOfferActions.ts",
    "src/lib/offers/useStartOfferTask.ts",
  ];
  for (const f of files) {
    it(`${f} builds the link with resolveOfferClickUrl`, () => {
      const src = readFileSync(f, "utf8");
      expect(src).toContain("resolveOfferClickUrl");
      // window.open must never receive a raw click_url / clickUrl value
      expect(src).not.toMatch(/window\.open\(\s*(offer|task|input)\??\.(click_url|clickUrl)\b/);
    });
  }
});

describe("offer task start flow is shared", () => {
  for (const f of ["src/routes/_authenticated/task.tsx", "src/routes/_authenticated/task-detail.offer.$id.tsx"]) {
    it(`${f} uses useStartOfferTask and never opens links itself`, () => {
      const src = readFileSync(f, "utf8");
      expect(src).toContain("useStartOfferTask");
      expect(src).not.toMatch(/window\.open\(\s*(offer|task|input)\??\.(click_url|clickUrl)\b/);
      expect(src).not.toContain("checkOfferTaskEligibility");
    });
  }
});
