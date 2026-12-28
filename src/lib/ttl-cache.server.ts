/**
 * Tiny per-instance TTL cache for hot, rarely-changing server reads (settings, provider config).
 * Each serverless instance keeps its own copy, so a change shows up everywhere within `ttlMs`.
 * Concurrent callers share one in-flight load. Errors are not cached.
 */
export function ttlCache<T>(ttlMs: number, load: () => Promise<T>) {
  let value: { data: T; expires: number } | null = null;
  let inFlight: Promise<T> | null = null;
  const get = async (): Promise<T> => {
    if (value && value.expires > Date.now()) return value.data;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const data = await load();
        value = { data, expires: Date.now() + ttlMs };
        return data;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };
  get.clear = () => {
    value = null;
  };
  return get;
}

/** Keyed variant (small key spaces only, e.g. a provider slug). */
export function ttlCacheByKey<K extends string, T>(ttlMs: number, load: (key: K) => Promise<T>) {
  const caches = new Map<K, ReturnType<typeof ttlCache<T>>>();
  const get = (key: K): Promise<T> => {
    let c = caches.get(key);
    if (!c) {
      c = ttlCache(ttlMs, () => load(key));
      caches.set(key, c);
    }
    return c();
  };
  get.clear = () => caches.clear();
  return get;
}
