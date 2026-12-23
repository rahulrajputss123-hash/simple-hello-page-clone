/**
 * Client-side analytics tracker
 *
 * Lightweight, cost-capped event tracking. Design:
 * - OFF by default. The owner flips app_settings key `analytics_enabled` (no deploy needed).
 *   The flag is read once per browser session (RPC get_analytics_enabled) and cached in
 *   sessionStorage. While it is off, nothing is queued, computed or sent.
 * - Batches up to 20 events. Flushes after 30 s (one timeout, started by the first queued
 *   event, no polling) or when the tab becomes hidden (sendBeacon). Hard cap of 60 events per session.
 * - The Supabase access token is sent in the JSON body so the server can verify it locally and
 *   fill user_id. It is never stored in event properties.
 * - anon_id in localStorage (random UUID), device type only, pathname only (no query/hash).
 */
import { supabase } from "@/integrations/supabase/client";

type EventProperties = Record<string, unknown>;

interface QueuedEvent {
  event_name: string;
  properties: EventProperties;
  page: string;
  device: string;
}

const ENDPOINT = "/api/analytics/track";
const BATCH_SIZE = 20;
const FLUSH_INTERVAL_MS = 30_000;
const MAX_EVENTS_PER_SESSION = 60;
const MAX_PENDING_BEFORE_FLAG = 20;
const FLAG_KEY = "an_on"; // sessionStorage: "1" | "0"
const COUNT_KEY = "an_n"; // sessionStorage: events accepted this session

const BLOCKED_KEYS = [
  "email", "phone", "password", "token", "secret", "key",
  "ip", "ipaddress", "ip_address", "authorization", "auth",
];

function sanitizeProperties(properties: EventProperties): EventProperties {
  const out: EventProperties = {};
  try {
    for (const [key, value] of Object.entries(properties)) {
      const lower = key.toLowerCase();
      if (BLOCKED_KEYS.some((b) => lower.includes(b))) continue;
      if (typeof value === "string") {
        if (value.includes("@") && value.includes(".")) continue;
        if (/\d{10,}/.test(value)) continue;
      }
      out[key] = value;
    }
  } catch {
    return {};
  }
  return out;
}

function detectDevice(): string {
  try {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes("android")) return "android";
    if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ipod")) return "ios";
    return "desktop";
  } catch {
    return "desktop";
  }
}

function currentPage(): string {
  try {
    return window.location.pathname || "/";
  } catch {
    return "/";
  }
}

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

type FlagState = "unknown" | "on" | "off";

class AnalyticsTracker {
  private flag: FlagState = "unknown";
  private flagRequested = false;
  /** Work submitted before the flag resolved. Dropped if the flag turns out off. */
  private pending: Array<() => void> = [];
  private queue: QueuedEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private anonId: string | null = null;
  private accessToken: string | null = null;
  private listenersAttached = false;
  private sessionCount = 0;

  /** Run `fn` only when analytics is on. Cheap no-op when off. */
  run(fn: () => void): void {
    try {
      if (this.flag === "off") return;
      if (this.flag === "on") {
        fn();
        return;
      }
      // Unknown: use the per-session cache, otherwise ask the server once.
      const cached = readSession(FLAG_KEY);
      if (cached === "0") {
        this.flag = "off";
        return;
      }
      if (cached === "1") {
        this.activate();
        fn();
        return;
      }
      if (this.pending.length < MAX_PENDING_BEFORE_FLAG) this.pending.push(fn);
      void this.resolveFlag();
    } catch (err) {
      console.warn("[analytics] run failed:", err);
    }
  }

  private async resolveFlag(): Promise<void> {
    if (this.flagRequested) return;
    this.flagRequested = true;
    let enabled = false;
    try {
      // Generated types predate this RPC (same pattern as get_maintenance_status).
      const rpc = supabase.rpc as unknown as (
        fn: "get_analytics_enabled",
      ) => Promise<{ data: unknown; error: { message: string } | null }>;
      const { data, error } = await rpc.call(supabase, "get_analytics_enabled");
      enabled = !error && data === true;
    } catch {
      enabled = false; // fail closed
    }
    writeSession(FLAG_KEY, enabled ? "1" : "0");
    if (!enabled) {
      this.flag = "off";
      this.pending = [];
      return;
    }
    this.activate();
    await this.loadToken();
    const work = this.pending.splice(0);
    for (const fn of work) {
      try {
        fn();
      } catch {
        /* never throw */
      }
    }
  }

  private activate() {
    if (this.flag === "on") return;
    this.flag = "on";
    try {
      this.sessionCount = Number(readSession(COUNT_KEY) ?? "0") || 0;
      this.anonId = this.getOrCreateAnonId();
      if (!this.listenersAttached) {
        this.listenersAttached = true;
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") this.flush(true);
        });
        // Keep the token fresh without any network call of our own.
        supabase.auth.onAuthStateChange((_event, session) => {
          this.accessToken = session?.access_token ?? null;
        });
      }
      void this.loadToken();
    } catch (err) {
      console.warn("[analytics] activate failed:", err);
    }
  }

  private async loadToken(): Promise<void> {
    try {
      const { data } = await supabase.auth.getSession(); // local storage read
      this.accessToken = data.session?.access_token ?? null;
    } catch {
      this.accessToken = null;
    }
  }

  private getOrCreateAnonId(): string {
    try {
      const stored = localStorage.getItem("anon_id");
      if (stored) return stored;
      const uuid = crypto.randomUUID();
      localStorage.setItem("anon_id", uuid);
      return uuid;
    } catch {
      return crypto.randomUUID();
    }
  }

  enqueue(eventName: string, properties: EventProperties, page: string): void {
    try {
      if (this.sessionCount >= MAX_EVENTS_PER_SESSION) return;
      this.sessionCount += 1;
      writeSession(COUNT_KEY, String(this.sessionCount));
      this.queue.push({
        event_name: eventName,
        properties: sanitizeProperties(properties),
        page,
        device: detectDevice(),
      });
      if (this.queue.length >= BATCH_SIZE) {
        this.flush(false);
      } else if (this.flushTimer === null) {
        this.flushTimer = setTimeout(() => this.flush(false), FLUSH_INTERVAL_MS);
      }
    } catch (err) {
      console.warn("[analytics] enqueue failed:", err);
    }
  }

  private flush(useBeacon: boolean): void {
    try {
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      if (this.queue.length === 0) return;
      const events = this.queue.splice(0, BATCH_SIZE);
      const body = JSON.stringify({
        anon_id: this.anonId,
        access_token: this.accessToken,
        events,
      });
      if (this.queue.length > 0) {
        // Leftovers (only possible if flush was called with >20 queued): send on the next tick.
        this.flushTimer = setTimeout(() => this.flush(false), 0);
      }
      if (useBeacon && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
        return;
      }
      fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).catch((err) => console.warn("[analytics] flush failed:", err));
    } catch (err) {
      console.warn("[analytics] flush error:", err);
    }
  }
}

let tracker: AnalyticsTracker | null = null;

function getTracker(): AnalyticsTracker | null {
  if (typeof window === "undefined") return null; // SSR safety
  if (!tracker) tracker = new AnalyticsTracker();
  return tracker;
}

/**
 * Track an analytics event. Does nothing while analytics_enabled is off.
 * @param eventName - Must be in the server allow-list
 * @param properties - Optional properties (max 2KB, no PII)
 */
export function track(eventName: string, properties?: EventProperties): void {
  const t = getTracker();
  if (!t || !eventName || typeof eventName !== "string") return;
  const page = currentPage();
  t.run(() => t.enqueue(eventName, properties ?? {}, page));
}

function cleanSource(value: string | null): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase().slice(0, 40);
  return /^[a-z0-9_.\-]+$/.test(v) ? v : undefined;
}

/**
 * Save utm_source / ref once, on the very first session on this device.
 * Sends one `signup_source` event. Does nothing while analytics is off.
 */
export function trackSignupSourceOnce(): void {
  const t = getTracker();
  if (!t) return;
  t.run(() => {
    try {
      if (localStorage.getItem("an_src")) return;
      const params = new URLSearchParams(window.location.search);
      const utm = cleanSource(params.get("utm_source"));
      const ref = cleanSource(params.get("ref"));
      const props: EventProperties = { utm_source: utm ?? (ref ? "referral" : "direct") };
      if (ref) props["ref"] = ref;
      localStorage.setItem("an_src", "1");
      t.enqueue("signup_source", props, currentPage());
    } catch {
      /* never throw */
    }
  });
}
