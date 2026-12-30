import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { needsViewerIp, usableCachedOffers } from "@/lib/offers/viewer-geo";

describe("viewer-geo feeds (AdBlueMedia)", () => {
  const list = [{ id: "old-us" }, { id: "real", geo: true }];
  it("shows only entries fetched with a viewer IP", () => {
    expect(needsViewerIp("adbluemedia")).toBe(true);
    expect(usableCachedOffers("adbluemedia", list).map((o) => o.id)).toEqual(["real"]);
    expect(usableCachedOffers("gemiad", list)).toHaveLength(2);
  });
  it("is wired: no refresh without an IP, skipped by the cron and the cold-country fallback", () => {
    const src = readFileSync("src/lib/offers/feed-cache.server.ts", "utf8");
    expect(src).toContain("needsViewerIp(provider.slug) && !ip");
    expect(src).toContain("if (needsViewerIp(provider.slug)) return; // no viewer IP in the cron");
    expect(src).toContain("providers.filter((p) => !needsViewerIp(p.slug))");
    expect(src).toContain("refreshViewerGeoFeeds(country, settings, ip);");
  });
});

describe("offer task switch", () => {
  it("changes only is_active (the old partial save crashed on description.trim and wiped fields)", () => {
    const ui = readFileSync("src/components/admin/OfferTasksManager.tsx", "utf8");
    expect(ui).toContain("toggleActive.mutate({ id: task.id, isActive: value })");
    const fns = readFileSync("src/lib/offer-tasks.functions.ts", "utf8");
    const block = fns.slice(fns.indexOf("export const setOfferTaskActive"), fns.indexOf("Delete offer task (admin only)"));
    expect(block).toContain("assertAdmin");
    expect(block).toContain("update({ is_active: data.isActive })");
  });
});
