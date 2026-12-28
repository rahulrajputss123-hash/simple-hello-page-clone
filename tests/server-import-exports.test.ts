import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Guards against `const { fn } = await import("./x.server")` where x.server does not export `fn`.
 * TypeScript can miss this when the result is loosely typed, so the page only failed at runtime
 * ("validateOfferTaskEligibility is not a function").
 */
const ROOT = resolve(__dirname, "..", "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

function resolveModule(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : resolve(dirname(from), spec);
  for (const c of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) if (existsSync(c)) return c;
  return null;
}

function exportedNames(file: string): Set<string> {
  const src = readFileSync(file, "utf8");
  const names = new Set<string>();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class|enum)\s+([A-Za-z0-9_$]+)/g)) names.add(m[1]!);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(",")) {
      const n = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (n) names.add(n);
    }
  }
  return names;
}

// Known, pre-existing mismatches that still need a separate fix (marketplace admin settings imports a
// module that does not export these names). Remove entries as they are fixed; new ones fail the test.
const KNOWN_BROKEN = new Set([
  "src/lib/marketplace.functions.ts|getMarketplaceSettingsImpl",
  "src/lib/marketplace.functions.ts|updateMarketplaceSettingsImpl",
]);

describe("dynamic server imports", () => {
  const problems: string[] = [];
  for (const file of walk(ROOT)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/const\s*\{([^}]+)\}\s*=\s*await\s+import\(\s*["']([^"']+)["']\s*\)/g)) {
      const target = resolveModule(file, m[2]!);
      if (!target) continue; // package imports
      const exported = exportedNames(target);
      for (const raw of m[1]!.split(",")) {
        const name = raw.trim().split(":")[0]!.trim();
        if (name && !exported.has(name) && !/export\s+\*\s+from/.test(readFileSync(target, "utf8"))) {
          const rel = file.replace(ROOT, "src");
          if (!KNOWN_BROKEN.has(`${rel}|${name}`)) problems.push(`${rel}: "${name}" is not exported by ${m[2]}`);
        }
      }
    }
  }
  it("every destructured dynamic import exists in the target module", () => {
    expect(problems).toEqual([]);
  });
});
