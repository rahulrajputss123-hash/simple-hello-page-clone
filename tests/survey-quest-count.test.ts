import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { countsAsSurveyCompletion, surveyDedupId } from "@/lib/quests/survey-count";

describe("survey quest counting", () => {
  it("TimeWall: only real surveys", () => {
    const c = (offername: string, api = false) => countsAsSurveyCompletion("timewall", { offername }, api);
    expect(c("Timesurveys")).toBe(true);
    for (const n of ["Timesurveys Screenout", "TimeWall Tasks", "Daily Streak", "Bonus Clicks", "Games", ""]) {
      expect(c(n), n).toBe(false);
    }
    expect(c("CPA Research", true)).toBe(true);
    expect(c("Timesurveys Screenout", true)).toBe(false);
  });
  it("other networks unchanged; TimeWall surveys are unique per transaction", () => {
    expect(countsAsSurveyCompletion("cpxresearch", {}, false)).toBe(true);
    expect(surveyDedupId("timewall", "Timesurveys", "tx1")).toBe("tx1");
    expect(surveyDedupId("cpxresearch", "123", "tx1")).toBe("123");
    expect(surveyDedupId("theoremreach", undefined, "tx1")).toBe("tx1");
  });
  it("network quest pays offers that do not count when the wallet option is on", () => {
    const src = readFileSync("src/lib/automation/postback.server.ts", "utf8");
    const net = src.slice(src.indexOf("NETWORK QUEST (original logic)"), src.indexOf("End of processQuestLogic"));
    expect(net.match(/return await notCounted\(\);/g)).toHaveLength(3);
    expect(src).toContain("if (!shouldCreditWallet)");
  });
});
