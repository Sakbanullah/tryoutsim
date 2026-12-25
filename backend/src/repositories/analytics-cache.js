/**
 * Short-lived cache for the two analytics reads (AUD-138).
 *
 * `GET /analytics` and `GET /analytics/trends` build a full snapshot from every submitted session of one learner.
 * Rendering the progress screen calls them repeatedly, so a 15-second cache removes the repeated scan while a submit
 * invalidates that learner's entries immediately. Concurrent misses share one build (single flight), so a burst of
 * readers does not multiply the query.
 */

/**
 * @param {{ttlMs?: number, now?: () => number, maxEntries?: number}} [options]
 * @returns {{get: <T>(key: string, build: () => Promise<T>) => Promise<T>, invalidate: (key: string) => void,
 *   invalidatePrefix: (prefix: string) => void}}
 */
export function createAnalyticsCache({ ttlMs = 15_000, now = Date.now, maxEntries = 1_000 } = {}) {
  /** @type {Map<string, {at: number, value?: unknown, pending?: Promise<unknown>}>} */
  const entries = new Map();

  /** Bound the map: the least recently inserted entry goes first. */
  function trim() {
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) return;
      entries.delete(oldest.value);
    }
  }

  /**
   * A cached value, or one build shared by every concurrent caller.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} build
   * @returns {Promise<T>}
   */
  async function get(key, build) {
    const hit = entries.get(key);
    if (hit !== undefined) {
      if (hit.pending !== undefined) return /** @type {Promise<T>} */ (hit.pending);
      if (now() - hit.at < ttlMs) return /** @type {T} */ (hit.value);
    }
    const pending = (async () => {
      try {
        const value = await build();
        entries.set(key, { at: now(), value });
        trim();
        return value;
      } catch (error) {
        entries.delete(key);
        throw error;
      }
    })();
    entries.set(key, { at: 0, pending });
    return pending;
  }

  /** Drop one entry, e.g. after a write that changes it. */
  function invalidate(key) {
    entries.delete(key);
  }

  /** Drop every entry of one owner prefix. */
  function invalidatePrefix(prefix) {
    for (const key of entries.keys()) {
      if (key.startsWith(prefix)) entries.delete(key);
    }
  }

  return { get, invalidate, invalidatePrefix };
}
