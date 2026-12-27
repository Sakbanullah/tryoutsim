/**
 * Per-learner write throttle (AUD-139).
 *
 * Autosave, pause/resume and submit are cheap individually, but one runaway client (a retry loop, a stuck tab) can
 * otherwise spend the whole pool. A token bucket per participant caps the write rate while letting an honest burst of
 * autosaves through; reads are not throttled. The bucket is per process, which matches the single-process target.
 */

/**
 * @param {{ratePerSecond?: number, burst?: number, now?: () => number, maxKeys?: number}} [options]
 * @returns {{take: (key: string) => boolean, size: () => number}}
 */
export function createWriteThrottle({ ratePerSecond = 10, burst = 30, now = Date.now, maxKeys = 10_000 } = {}) {
  /** @type {Map<string, {tokens: number, at: number}>} */
  const buckets = new Map();

  /**
   * Keep the map bounded even when every key is fresh: drop buckets that would refill fully anyway, then the least
   * recently seen ones (SEC-07). A fresh key per request must not be able to grow the map without limit.
   */
  function trim() {
    if (buckets.size <= maxKeys) return;
    const at = now();
    for (const [key, bucket] of buckets) {
      if (at - bucket.at > (burst / ratePerSecond) * 1000) buckets.delete(key);
      if (buckets.size <= maxKeys) return;
    }
    const overflow = buckets.size - maxKeys;
    if (overflow <= 0) return;
    const oldest = [...buckets.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, overflow);
    for (const [key] of oldest) buckets.delete(key);
  }

  /**
   * Whether one write may proceed for `key`. Refills by elapsed time since the bucket was last touched.
   * @param {string} key
   * @returns {boolean}
   */
  function take(key) {
    const at = now();
    const bucket = buckets.get(key) ?? { tokens: burst, at };
    const refilled = Math.min(burst, bucket.tokens + ((at - bucket.at) / 1000) * ratePerSecond);
    if (refilled < 1) {
      buckets.set(key, { tokens: refilled, at });
      return false;
    }
    buckets.set(key, { tokens: refilled - 1, at });
    trim();
    return true;
  }

  return { take, size: () => buckets.size };
}
