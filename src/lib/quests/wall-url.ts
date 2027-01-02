/**
 * Which providers can open a wall inside a network quest (pure). Must stay in step with
 * buildQuestOfferwallUrl in quests.server.ts: a provider not listed here is not shown in quests.
 */
const QUEST_WALL_SLUGS = new Set([
  "mooffers",
  "affike",
  "revtoo",
  "gemiad",
  "timewall",
  "cpxresearch",
  "adswedmedia",
  "playtime",
  "taskwall",
  "bitcotasks",
  "offerwallme",
  "theoremreach",
  "torox",
  "rapidoreach",
]);

/** Server secret each signed wall needs; without it the URL cannot be built. */
const REQUIRED_ENV: Record<string, string> = {
  offerwallme: "OFFERWALLME_SECRET_KEY",
  theoremreach: "THEOREMREACH_SECRET_KEY",
  torox: "TOROX_WALL_TOKEN",
  rapidoreach: "RAPIDOREACH_APP_KEY",
};

export function canBuildQuestWall(
  provider: { slug?: string | null; app_id?: string | null; enabled?: boolean | null },
  env: Record<string, string | undefined>,
): boolean {
  const slug = provider.slug ?? "";
  if (provider.enabled === false || !QUEST_WALL_SLUGS.has(slug)) return false;
  if (!provider.app_id?.trim()) return false;
  const secret = REQUIRED_ENV[slug];
  return !secret || Boolean(env[secret]?.trim());
}
