import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { canBuildQuestWall } from "@/lib/quests/wall-url";
import { openModeOf } from "@/lib/sdk-offerwall/open-mode";

describe("quest wall availability", () => {
  const p = (slug: string, extra: Record<string, unknown> = {}) => ({ slug, app_id: "a1", enabled: true, ...extra });
  it("allows bitcotasks and hides what cannot be built", () => {
    expect(canBuildQuestWall(p("bitcotasks"), {})).toBe(true);
    expect(canBuildQuestWall(p("cpalead"), {})).toBe(false);
    expect(canBuildQuestWall(p("bitcotasks", { app_id: "" }), {})).toBe(false);
    expect(canBuildQuestWall(p("bitcotasks", { enabled: false }), {})).toBe(false);
  });
  it("signed walls need their server secret", () => {
    expect(canBuildQuestWall(p("torox"), {})).toBe(false);
    expect(canBuildQuestWall(p("torox"), { TOROX_WALL_TOKEN: "x" })).toBe(true);
  });
  it("every listed wall has a URL builder", () => {
    const server = readFileSync("src/lib/quests.server.ts", "utf8");
    const list = readFileSync("src/lib/quests/wall-url.ts", "utf8").split("const QUEST_WALL_SLUGS")[1]!.split("]")[0]!;
    for (const m of list.matchAll(/"([a-z]+)"/g)) expect(server).toContain(`slug === "${m[1]}"`);
  });
});

describe("open mode", () => {
  it("defaults to a new tab", () => {
    expect(openModeOf(undefined)).toBe("new_tab");
    expect(openModeOf({})).toBe("new_tab");
    expect(openModeOf({ open_mode: "IFRAME" })).toBe("new_tab");
    expect(openModeOf({ open_mode: "iframe" })).toBe("iframe");
  });
});
