import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  RECOMPRESS_MAX_FILES_PER_CALL,
  isRecompressed,
  needsRecompress,
  parsePublicStorageUrl,
  recompressedPath,
} from "@/lib/admin/recompress-assets";
import { ttlCache, ttlCacheByKey } from "@/lib/ttl-cache.server";

const base = "https://abc.supabase.co/storage/v1/object/public";

describe("recompress helpers", () => {
  it("parses only our three public buckets", () => {
    expect(parsePublicStorageUrl(`${base}/banner-assets/offers/u1/1-a%20b.png`)).toEqual({ bucket: "banner-assets", path: "offers/u1/1-a b.png" });
    expect(parsePublicStorageUrl(`${base}/task-assets/x.webp`)?.bucket).toBe("task-assets");
    expect(parsePublicStorageUrl(`${base}/offer-proofs/x.png`)).toBeNull();
    expect(parsePublicStorageUrl("https://evil.test/a.png")).toBeNull();
    expect(parsePublicStorageUrl(`${base}/banner-assets/../secret.png`)).toBeNull();
    expect(parsePublicStorageUrl(null)).toBeNull();
  });
  it("only files over 200 KB that are not already recompressed", () => {
    expect(needsRecompress("a.png", 200 * 1024)).toBe(false);
    expect(needsRecompress("a.png", 200 * 1024 + 1)).toBe(true);
    expect(needsRecompress("a.png", null)).toBe(false);
    expect(needsRecompress("x-recompressed.webp", 900_000)).toBe(false);
  });
  it("new path is next to the old one, webp, and never equal to it", () => {
    const p = recompressedPath("offers/u1/1-hero.png", 1234);
    expect(p).toBe("offers/u1/1234-1-hero-recompressed.webp");
    expect(p).not.toBe("offers/u1/1-hero.png");
    expect(isRecompressed(p)).toBe(true);
    expect(recompressedPath("hero.png", 5)).toBe("5-hero-recompressed.webp");
  });
  it("the route is admin-only, dry run by default, capped, and never overwrites", () => {
    const src = readFileSync("src/routes/api/admin/recompress-assets.ts", "utf8");
    expect(src).toContain('requireRole(data.user.id, ["admin"])');
    expect(src).toContain("body?.apply === true");
    expect(src).toContain("upsert: false");
    expect(src).toContain('cacheControl: "31536000"');
    expect(src).not.toContain(".remove(");
    expect(RECOMPRESS_MAX_FILES_PER_CALL).toBeLessThanOrEqual(10);
  });
});

describe("ttlCache", () => {
  it("loads once within the ttl, shares in-flight loads, reloads after clear, does not cache errors", async () => {
    let calls = 0;
    const get = ttlCache(60_000, async () => ++calls);
    const [a, b] = await Promise.all([get(), get()]);
    expect([a, b, calls]).toEqual([1, 1, 1]);
    expect(await get()).toBe(1);
    get.clear();
    expect(await get()).toBe(2);

    let fail = true;
    const flaky = ttlCache(60_000, async () => {
      if (fail) throw new Error("boom");
      return "ok";
    });
    await expect(flaky()).rejects.toThrow("boom");
    fail = false;
    expect(await flaky()).toBe("ok");
  });
  it("expires after the ttl and keeps keys separate", async () => {
    let n = 0;
    const short = ttlCache(1, async () => ++n);
    await short();
    await new Promise((r) => setTimeout(r, 5));
    expect(await short()).toBe(2);
    const byKey = ttlCacheByKey(60_000, async (k: string) => `${k}:${++n}`);
    expect(await byKey("a")).toBe(await byKey("a"));
    expect(await byKey("b")).not.toBe(await byKey("a"));
  });
});
