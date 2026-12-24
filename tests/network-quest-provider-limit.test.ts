import { describe, it, expect } from "vitest";
import {
  effectiveMaxPerProvider,
  insertNetworkCompletion,
  type NetworkCompletionDb,
} from "@/lib/quests/network-completion.server";

/**
 * Network quest: max completions per provider (quests.max_per_network).
 * In-memory fake of quest_network_completions that enforces the same unique indexes as Postgres:
 *   provider_seq_uniq (session_id, provider_id, provider_seq) WHERE kind='network'
 *   step_uniq         (session_id, step_index)
 *   conversion_uniq   (conversion_id)
 * Reads and writes are separated by async ticks so concurrent callers really interleave.
 */

type Row = Record<string, unknown>;

function makeDb(schema: "new" | "legacy" = "new") {
  const rows: Row[] = [];
  const stats = { collisions: 0 };
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  class Q {
    private f: Array<[string, unknown]> = [];
    private ins: Row | null = null;
    select() { return this; }
    insert(r: Row) { this.ins = r; return this; }
    eq(c: string, v: unknown) { this.f.push([c, v]); return this; }
    async maybeSingle() {
      await tick();
      const r = this.ins!;
      if (schema === "legacy" && "provider_seq" in r) {
        return { data: null, error: { code: "PGRST204", message: "Could not find the 'provider_seq' column of 'quest_network_completions'" } };
      }
      const clash = (name: string) => {
        stats.collisions++;
        return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${name}"` } };
      };
      if (rows.some((x) => x["conversion_id"] === r["conversion_id"])) return clash("quest_network_completions_conversion_uniq");
      if (rows.some((x) => x["session_id"] === r["session_id"] && x["step_index"] === r["step_index"])) return clash("quest_network_completions_step_uniq");
      if (schema === "legacy") {
        if (rows.some((x) => x["session_id"] === r["session_id"] && x["provider_id"] === r["provider_id"])) return clash("quest_network_completions_network_uniq");
      } else if (
        rows.some(
          (x) =>
            x["session_id"] === r["session_id"] &&
            x["provider_id"] === r["provider_id"] &&
            x["provider_seq"] === r["provider_seq"],
        )
      ) {
        return clash("quest_network_completions_provider_seq_uniq");
      }
      const saved = { id: `c${rows.length + 1}`, ...r };
      rows.push(saved);
      return { data: saved, error: null };
    }
    then(resolve: (v: unknown) => void) {
      return tick().then(() => resolve({ data: rows.filter((x) => this.f.every(([c, v]) => x[c] === v)).map((x) => ({ ...x })), error: null }));
    }
  }
  const db: NetworkCompletionDb = { from: () => new Q() };
  return { db, rows, stats };
}

const noSleep = async () => {};
let conv = 0;
const call = (db: NetworkCompletionDb, providerId: string, max: number | null | undefined, session = "s1") =>
  insertNetworkCompletion(db, { sessionId: session, providerId, conversionId: `cv${++conv}`, usd: 1, maxPerProvider: max }, { sleep: noSleep });

describe("effectiveMaxPerProvider", () => {
  it("NULL / invalid / <1 mean 1", () => {
    expect(effectiveMaxPerProvider(null)).toBe(1);
    expect(effectiveMaxPerProvider(undefined)).toBe(1);
    expect(effectiveMaxPerProvider(0)).toBe(1);
    expect(effectiveMaxPerProvider(Number.NaN)).toBe(1);
    expect(effectiveMaxPerProvider(3)).toBe(3);
  });
});

describe("limit 1 (current behaviour)", () => {
  for (const max of [null, 1] as const) {
    it(`max=${String(max)}: each provider counts once, other providers still count`, async () => {
      const { db, rows } = makeDb();
      expect(await call(db, "A", max)).toMatchObject({ status: "inserted", stepIndex: 1, providerSeq: 1 });
      expect(await call(db, "A", max)).toMatchObject({ status: "provider_limit", maxPerProvider: 1 });
      expect(await call(db, "B", max)).toMatchObject({ status: "inserted", stepIndex: 2, providerSeq: 1 });
      expect(rows).toHaveLength(2);
    });
  }
});

describe("limit 3, all from one provider", () => {
  it("counts the provider 3 times with sequential provider_seq/step_index, then stops", async () => {
    const { db, rows } = makeDb();
    const results = [await call(db, "A", 3), await call(db, "A", 3), await call(db, "A", 3)];
    expect(results).toEqual([
      { status: "inserted", stepIndex: 1, providerSeq: 1 },
      { status: "inserted", stepIndex: 2, providerSeq: 2 },
      { status: "inserted", stepIndex: 3, providerSeq: 3 },
    ]);
    expect(await call(db, "A", 3)).toMatchObject({ status: "provider_limit", providerSeq: 4, maxPerProvider: 3 });
    expect(rows).toHaveLength(3);
  });

  it("is per session: another session starts again at seq 1", async () => {
    const { db } = makeDb();
    await call(db, "A", 2, "s1");
    expect(await call(db, "A", 2, "s2")).toMatchObject({ status: "inserted", providerSeq: 1, stepIndex: 1 });
  });
});

describe("concurrent postbacks never exceed the limit", () => {
  it("8 parallel postbacks, limit 3 -> exactly 3 rows with unique provider_seq 1..3", async () => {
    const { db, rows, stats } = makeDb();
    const results = await Promise.all(Array.from({ length: 8 }, () => call(db, "A", 3)));
    expect(stats.collisions).toBeGreaterThan(0); // they really raced
    expect(results.filter((r) => r.status === "inserted")).toHaveLength(3);
    expect(results.filter((r) => r.status === "provider_limit")).toHaveLength(5);
    expect(rows.map((r) => r["provider_seq"]).sort()).toEqual([1, 2, 3]);
    expect(new Set(rows.map((r) => r["step_index"])).size).toBe(3);
  });

  it("5 parallel postbacks, limit 1 -> exactly 1 row", async () => {
    const { db, rows } = makeDb();
    const results = await Promise.all(Array.from({ length: 5 }, () => call(db, "A", null)));
    expect(results.filter((r) => r.status === "inserted")).toHaveLength(1);
    expect(results.filter((r) => r.status === "provider_limit")).toHaveLength(4);
    expect(rows).toHaveLength(1);
  });
});

describe("app deployed before the migration (no provider_seq column)", () => {
  it("falls back to the old schema: first counts, second hits the old unique index -> provider_limit", async () => {
    const { db, rows } = makeDb("legacy");
    expect(await call(db, "A", 3)).toMatchObject({ status: "inserted", stepIndex: 1 });
    expect(await call(db, "A", 3)).toMatchObject({ status: "provider_limit" });
    expect(rows).toHaveLength(1);
  });
});
