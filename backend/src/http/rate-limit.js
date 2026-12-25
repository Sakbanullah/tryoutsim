/**
 * Per-learner write throttle (AUD-139).
 *
 * Autosave, pause/resume and submit are cheap individually, but one runaway client (a retry loop, a stuck tab) can
 * otherwise spend the whole pool. A token bucket per participant caps the write rate while letting an honest burst of
 * autosaves through; reads are not throttled. The bucket is per process, which matches the single-process target.
 */

/**
 * @param {{ratePerSecond?: number, burst?: number, now?: () => number, maxKeys?: number}} [options]
 * @returns {{take: (key: string) => boolean}}
 */
export function createWriteThrottle({ ratePerSecond = 10, burst = 30, now = Date.now, maxKeys = 10_000 } = {}) {
  /** @type {Map<string, {tokens: number, at: number}>} */
  const buckets = new Map();

  /** Drop buckets that would refill fully anyway, so memory follows active learners, not all learners ever seen. */
  function trim() {
    if (buckets.size <= maxKeys) return;
    const at = now();
    for (const [key, bucket] of buckets) {
      if (at - bucket.at > (burst / ratePerSecond) * 1000) buckets.delete(key);
      if (buckets.size <= maxKeys) return;
    }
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

  return { take };
}
