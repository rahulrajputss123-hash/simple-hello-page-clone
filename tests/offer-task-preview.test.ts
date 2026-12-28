import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { countryMatches, deviceMatches, effectiveTargeting, taskMatchesViewer } from "@/lib/offer-tasks/targeting";

/** In-memory app_settings + has_role stub. */
const store = new Map<string, unknown>();
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      let key = "";
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = (_c: string, v: string) => {
        key = v;
        return chain;
      };
      chain.maybeSingle = async () => ({ data: store.has(key) ? { value: store.get(key) } : null, error: null });
      chain.upsert = async (row: { key: string; value: unknown }) => {
        store.set(row.key, row.value);
        return { error: null };
      };
      return chain;
    },
  },
}));

import {
  isOfferTaskPreviewActive,
  offerTaskPreviewKey,
  readOfferTaskPreviewFlag,
  writeOfferTaskPreviewFlag,
} from "@/lib/offer-tasks/preview.server";

const roleClient = (admins: string[]) => ({
  rpc: async (_fn: string, args: Record<string, unknown>) => ({ data: admins.includes(String(args["_user_id"])) }),
});

describe("preview mode gating (server)", () => {
  beforeEach(() => store.clear());

  it("admin with own flag ON -> active", async () => {
    store.set(offerTaskPreviewKey("admin-1"), true);
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1"]), "admin-1")).toBe(true);
  });

  it("admin with flag OFF or unset (default) -> not active", async () => {
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1"]), "admin-1")).toBe(false);
    store.set(offerTaskPreviewKey("admin-1"), false);
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1"]), "admin-1")).toBe(false);
  });

  it("non-admin is never active, even if a flag row exists for them", async () => {
    store.set(offerTaskPreviewKey("user-9"), true);
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1"]), "user-9")).toBe(false);
  });

  it("flag is per admin: admin-2's flag does not turn on admin-1", async () => {
    store.set(offerTaskPreviewKey("admin-2"), true);
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1", "admin-2"]), "admin-1")).toBe(false);
    expect(await isOfferTaskPreviewActive(roleClient(["admin-1", "admin-2"]), "admin-2")).toBe(true);
  });

  it("fails closed when the role check throws", async () => {
    store.set(offerTaskPreviewKey("admin-1"), true);
    const broken = { rpc: async () => { throw new Error("db down"); } };
    expect(await isOfferTaskPreviewActive(broken, "admin-1")).toBe(false);
  });

  it("accepts boolean, 'true' and {enabled:true} stored values; write round-trips", async () => {
    store.set(offerTaskPreviewKey("a"), "true");
    expect(await readOfferTaskPreviewFlag("a")).toBe(true);
    store.set(offerTaskPreviewKey("a"), { enabled: true });
    expect(await readOfferTaskPreviewFlag("a")).toBe(true);
    await writeOfferTaskPreviewFlag("a", false);
    expect(await readOfferTaskPreviewFlag("a")).toBe(false);
    await writeOfferTaskPreviewFlag("a", true);
    expect(await readOfferTaskPreviewFlag("a")).toBe(true);
  });
});

describe("targeting helpers", () => {
  it("task override wins, otherwise offer values", () => {
    expect(effectiveTargeting({ countries: ["US"], devices: [] }, { countries: ["IN"], devices: ["ios"] })).toEqual({
      countries: ["US"],
      devices: ["ios"],
    });
  });
  it("country: worldwide ok, restricted needs a known matching country", () => {
    expect(countryMatches([], null)).toBe(true);
    expect(countryMatches(["US"], null)).toBe(false);
    expect(countryMatches(["US"], "in")).toBe(false);
    expect(countryMatches(["US", "IN"], "in")).toBe(true);
  });
  it("device: mobile alias, unknown viewer device allowed", () => {
    expect(deviceMatches([], "ios")).toBe(true);
    expect(deviceMatches(["ios"], null)).toBe(true);
    expect(deviceMatches(["ios"], "android")).toBe(false);
    expect(deviceMatches(["mobile"], "android")).toBe(true);
    expect(deviceMatches(["web"], "ios")).toBe(false);
  });
  it("taskMatchesViewer combines both", () => {
    const task = { countries: ["US"], devices: ["ios"] };
    expect(taskMatchesViewer(task, null, { country: "US", device: "ios" })).toBe(true);
    expect(taskMatchesViewer(task, null, { country: "IN", device: "ios" })).toBe(false);
    expect(taskMatchesViewer(task, null, { country: "US", device: "android" })).toBe(false);
  });
});

describe("wiring (source guards)", () => {
  const user = readFileSync("src/lib/offer-tasks.functions.user.ts", "utf8");
  const fns = readFileSync("src/lib/offer-tasks.functions.ts", "utf8");
  const hook = readFileSync("src/lib/offers/useStartOfferTask.ts", "utf8");

  it("task list: preview only lifts country/device; inactive tasks/offers stay filtered", () => {
    expect(user).toContain("isOfferTaskPreviewActive(context.supabase, context.userId)");
    expect(user).toContain("if (previewActive) return true;");
    expect(user).toContain('.eq("is_active", true)');
    expect(user).toContain("offer.is_active === true");
    // the preview shortcut sits before the geo and device checks
    expect(user.indexOf("if (previewActive) return true;")).toBeLessThan(user.indexOf("Check geo restrictions"));
    expect(user.indexOf("if (previewActive) return true;")).toBeLessThan(user.indexOf("Check device restrictions"));
  });

  it("start validation blocks non-matching tasks in preview, decided server-side (no client input)", () => {
    expect(fns).toContain("preview_not_for_viewer");
    expect(fns).toContain("isOfferTaskPreviewActive(context.supabase, context.userId)");
    expect(fns).toMatch(/validateOfferTaskEligibilitySchema = z\.object\(\{\s*taskId: z\.string\(\),\s*\}\)/);
  });

  it("preview switch functions are admin-only", () => {
    for (const name of ["getOfferTaskPreviewMode", "setOfferTaskPreviewMode"]) {
      const start = fns.indexOf(`export const ${name} =`);
      expect(start).toBeGreaterThan(-1);
      const rest = fns.slice(start + 10);
      const next = rest.search(/\nexport const /);
      const block = next === -1 ? rest : rest.slice(0, next);
      expect(block).toContain("requireSupabaseAuth");
      expect(block).toContain("assertAdmin");
    }
  });

  it("UI hook refuses to start a preview-only task before any server call", () => {
    expect(hook).toContain("task.can_start === false");
    expect(hook.indexOf("task.can_start === false")).toBeLessThan(hook.indexOf("validateEligibility({"));
  });
});
