/**
 * A tiny in-process cache with TTL, single-flight loading, and a hard entry cap.
 *
 * One process, one machine: a Map is the whole cache (AUD-10 follow-up). Single-flight matters more than the TTL —
 * a screen that mounts several components at once must not run the same expensive query several times.
 */

/**
 * @param {{ttlMs?: number, max?: number, now?: () => number}} [options]
 * @returns {{
 *   getOrLoad: <T>(key: string, load: () => Promise<T>) => Promise<T>,
 *   clear: (key?: string) => void,
 *   size: () => number,
 * }}
 */
export function createCache({ ttlMs = 15000, max = 32, now = Date.now } = {}) {
  /** @type {Map<string, {value: unknown, expiresAt: number}>} */
  const entries = new Map();
  /** @type {Map<string, Promise<unknown>>} */
  const inflight = new Map();

  return {
    async getOrLoad(key, load) {
      const hit = entries.get(key);
      if (hit !== undefined && hit.expiresAt > now()) return hit.value;

      const pending = inflight.get(key);
      if (pending !== undefined) return pending;

      const started = /** @type {Promise<unknown>} */ (load())
        .then((value) => {
          entries.set(key, { value, expiresAt: now() + ttlMs });
          // Oldest insertion goes first: Map keeps insertion order and this cache never re-inserts a live key.
          while (entries.size > max) entries.delete(entries.keys().next().value);
          return value;
        })
        .finally(() => inflight.delete(key));

      inflight.set(key, started);
      return started;
    },

    clear(key) {
      if (key === undefined) entries.clear();
      else entries.delete(key);
    },

    size() {
      return entries.size;
    },
  };
}
