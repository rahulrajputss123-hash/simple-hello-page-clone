/**
 * How many Offerwall cards the Home screen and the Offers page show before "View All"
 * (the rest are on /offerwall). Stored in app_settings under OFFERWALL_HOME_CARDS_KEY, set by the admin.
 */
export const OFFERWALL_HOME_CARDS_KEY = "offerwall_home_cards";
export const OFFERWALL_HOME_CARDS_DEFAULT = 6;
export const OFFERWALL_HOME_CARDS_MIN = 1;
export const OFFERWALL_HOME_CARDS_MAX = 24;
/** Choices shown in the admin panel. */
export const OFFERWALL_HOME_CARDS_CHOICES = [4, 6, 8] as const;

/** app_settings.value (number, numeric string or {count}) -> a safe card count. */
export function normalizeOfferwallHomeCards(value: unknown): number {
  const raw =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)["count"]
      : value;
  const n = typeof raw === "string" ? Number(raw.trim()) : typeof raw === "number" ? raw : NaN;
  if (!Number.isInteger(n)) return OFFERWALL_HOME_CARDS_DEFAULT;
  if (n < OFFERWALL_HOME_CARDS_MIN || n > OFFERWALL_HOME_CARDS_MAX) return OFFERWALL_HOME_CARDS_DEFAULT;
  return n;
}
