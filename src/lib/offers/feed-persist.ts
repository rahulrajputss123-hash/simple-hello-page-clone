/**
 * Persist the last Featured feed per scope so reopening the app shows it instantly.
 * Uses safeStorage (localStorage with in-memory fallback). Stores only the feed response
 * ({country, offers}) plus savedAt / userId / scope — never tokens or anything else.
 * Every storage access is wrapped in try/catch; a bad or foreign entry is ignored.
 */
import { safeStorage } from "@/lib/safe-storage";

export type FeedScope = "home" | "all" | "games" | "apps";

export type PersistedFeed<T> = {
  savedAt: number;
  userId: string;
  country: string;
  scope: FeedScope;
  offers: T[];
};

const KEY_PREFIX = "cashgpt:feed:v1:";
const SCOPES: FeedScope[] = ["home", "all", "games", "apps"];
export const FEED_PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** ~1.5 MB of JSON text (UTF-16 length is a close enough proxy). */
export const FEED_PERSIST_MAX_CHARS = 1_500_000;
const WRITE_THROTTLE_MS = 10_000;

const lastWriteAt = new Map<FeedScope, number>();

export function feedPersistKey(scope: FeedScope): string {
  return KEY_PREFIX + scope;
}

/** Read a persisted feed for this user/scope, or null if missing, foreign, too old or too big. */
export function readPersistedFeed<T>(
  scope: FeedScope,
  userId: string | null | undefined,
  now = Date.now(),
): PersistedFeed<T> | null {
  // Browser only: on the server safeStorage falls back to a process-wide memory map.
  if (!userId || typeof window === "undefined") return null;
  try {
    const raw = safeStorage.getItem(feedPersistKey(scope));
    if (!raw) return null;
    if (raw.length > FEED_PERSIST_MAX_CHARS) {
      safeStorage.removeItem(feedPersistKey(scope));
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedFeed<T>>;
    if (
      !parsed ||
      parsed.userId !== userId ||
      parsed.scope !== scope ||
      typeof parsed.savedAt !== "number" ||
      typeof parsed.country !== "string" ||
      !Array.isArray(parsed.offers)
    ) {
      return null;
    }
    if (now - parsed.savedAt > FEED_PERSIST_MAX_AGE_MS || parsed.savedAt > now + 60_000) return null;
    return parsed as PersistedFeed<T>;
  } catch {
    return null;
  }
}

/** Store a feed (max 1 write per 10 s per scope; skipped when over the size limit). */
export function writePersistedFeed<T>(
  scope: FeedScope,
  userId: string | null | undefined,
  feed: { country: string; offers: T[] },
  now = Date.now(),
): boolean {
  if (!userId || typeof window === "undefined") return false;
  const last = lastWriteAt.get(scope) ?? 0;
  if (now - last < WRITE_THROTTLE_MS) return false;
  try {
    const value: PersistedFeed<T> = {
      savedAt: now,
      userId,
      country: feed.country,
      scope,
      offers: feed.offers,
    };
    const json = JSON.stringify(value);
    if (json.length > FEED_PERSIST_MAX_CHARS) return false;
    safeStorage.setItem(feedPersistKey(scope), json);
    lastWriteAt.set(scope, now);
    return true;
  } catch {
    return false;
  }
}

/** Remove every persisted feed (called on sign-out). */
export function clearPersistedFeeds(): void {
  if (typeof window === "undefined") return;
  for (const scope of SCOPES) {
    try {
      safeStorage.removeItem(feedPersistKey(scope));
    } catch {
      /* ignore */
    }
  }
  lastWriteAt.clear();
}
