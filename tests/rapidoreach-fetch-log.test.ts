import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  formatRapidoReachFetchLine,
  logRapidoReachFetch,
  normalizeRapidoReachResult,
  resetRapidoReachFetchLog,
  shouldLogRapidoReachFetch,
} from "@/lib/surveys/rapidoreach-fetch-log";

afterEach(() => {
  resetRapidoReachFetchLog();
  vi.restoreAllMocks();
});

describe("rapidoreach fetch log", () => {
  it("logs a user at most once per hour", () => {
    const t0 = 1_000_000;
    expect(shouldLogRapidoReachFetch("u1", t0)).toBe(true);
    expect(shouldLogRapidoReachFetch("u1", t0 + 59 * 60_000)).toBe(false);
    expect(shouldLogRapidoReachFetch("u2", t0 + 1000)).toBe(true);
    expect(shouldLogRapidoReachFetch("u1", t0 + 60 * 60_000)).toBe(true);
  });

  it("maps results: known codes by name, everything else is error", () => {
    expect(normalizeRapidoReachResult("SUCCESS")).toBe("SUCCESS");
    expect(normalizeRapidoReachResult("NOT_FOUND")).toBe("NOT_FOUND");
    expect(normalizeRapidoReachResult("FRAUD_BLOCKED")).toBe("FRAUD_BLOCKED");
    expect(normalizeRapidoReachResult("")).toBe("error");
    expect(normalizeRapidoReachResult(null)).toBe("error");
    expect(normalizeRapidoReachResult("<script>x</script>")).toBe("error");
  });

  it("line has user id, country, result and count only", () => {
    const line = formatRapidoReachFetchLine({ userId: "user-1", country: "IN", result: "SUCCESS", surveyCount: 4 });
    expect(line).toBe("[rapidoreach-survey-fetch] user=user-1 country=IN result=SUCCESS surveys=4");
    expect(formatRapidoReachFetchLine({ userId: "u", country: "india\n", result: "error", surveyCount: 0 })).toContain("country=??");
  });

  it("prints one line then stays quiet for the same user", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logRapidoReachFetch({ userId: "u1", country: "IN", code: "NOT_FOUND", surveyCount: 0, now: 5 });
    logRapidoReachFetch({ userId: "u1", country: "IN", code: "SUCCESS", surveyCount: 3, now: 6 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).toContain("result=NOT_FOUND");
  });

  it("the fetch code never passes IP, key, UID, city or messages to the log", () => {
    const src = readFileSync("src/lib/surveys/survey-feed.server.ts", "utf8");
    const calls = src.match(/logRapidoReachFetch\(\{[^}]*\}\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) expect(c).not.toMatch(/ip|apiKey|city|appId|message/i);
    expect(src).toContain("logResult(surveys.length)");
  });
});
