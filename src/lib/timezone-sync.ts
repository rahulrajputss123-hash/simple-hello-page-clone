/**
 * Call updateUserTimezone only when the browser timezone differs from the last value this device
 * sent for this user (and once after login, because sign-out clears the stored value).
 * QuestTracking and StarterQuests both mount on many pages; this dedupes them within a page load too.
 */
import { safeStorage } from "@/lib/safe-storage";

const KEY_PREFIX = "cashgpt:tz:v1:";
/** When the server refused (e.g. the 7-day change limit), retry at most once per day. */
const RETRY_AFTER_FAILURE_MS = 24 * 60 * 60 * 1000;

type Stored = { tz: string; ok: boolean; at: number };

const inFlight = new Map<string, Promise<void>>();

function read(userId: string): Stored | null {
  try {
    const raw = safeStorage.getItem(KEY_PREFIX + userId);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Stored>;
    if (typeof v.tz !== "string" || typeof v.ok !== "boolean" || typeof v.at !== "number") return null;
    return v as Stored;
  } catch {
    return null;
  }
}

export function detectBrowserTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** True when updateUserTimezone should be called for this user + timezone. */
export function shouldSyncTimezone(userId: string, tz: string, now = Date.now()): boolean {
  const last = read(userId);
  if (!last || last.tz !== tz) return true;
  return !last.ok && now - last.at > RETRY_AFTER_FAILURE_MS;
}

export function syncTimezoneIfChanged(
  userId: string | null | undefined,
  send: (tz: string) => Promise<{ success?: boolean } | unknown>,
): Promise<void> {
  if (!userId || typeof window === "undefined") return Promise.resolve();
  const tz = detectBrowserTimezone();
  if (!tz || !shouldSyncTimezone(userId, tz)) return Promise.resolve();

  const key = `${userId}:${tz}`;
  const running = inFlight.get(key);
  if (running) return running;

  const p = (async () => {
    try {
      const res = await send(tz);
      const ok = Boolean(res && typeof res === "object" && (res as { success?: boolean }).success);
      safeStorage.setItem(KEY_PREFIX + userId, JSON.stringify({ tz, ok, at: Date.now() } satisfies Stored));
    } catch (err) {
      // Network/server error: store nothing so the next page load tries again.
      console.error("[timezone] Failed to update:", err);
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
}

/** Forget stored timezones (sign-out), so the next login sends it once. */
export function clearTimezoneSync(): void {
  if (typeof window === "undefined") return;
  try {
    const ls = window.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith(KEY_PREFIX)) keys.push(k);
    }
    for (const k of keys) safeStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
