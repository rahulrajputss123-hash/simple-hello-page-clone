import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** Settings writers must require a signed-in ADMIN (they use the service-role client). */
const cases: Array<[string, string[]]> = [
  ["src/lib/marketplace/admin-settings.server.ts", ["updateMarketplaceSettings", "updateReferralSettings"]],
  ["src/lib/surveys/admin-settings.server.ts", ["getSurveyAdminSettings", "updateSurveyAdminSettings"]],
];

describe("admin settings server functions are admin-only", () => {
  for (const [file, fns] of cases) {
    for (const fn of fns) {
      it(`${fn} (${file}) uses requireSupabaseAuth + assertAdmin`, () => {
        const src = readFileSync(file, "utf8");
        const start = src.indexOf(`export const ${fn} =`);
        expect(start).toBeGreaterThan(-1);
        const rest = src.slice(start + 10);
        const next = rest.search(/\nexport const /);
        const block = next === -1 ? rest : rest.slice(0, next);
        expect(block).toContain("requireSupabaseAuth");
        expect(block).toContain("assertAdmin");
      });
    }
  }
});
