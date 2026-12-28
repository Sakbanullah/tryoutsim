/**
 * Analytics metric primitives (ANALYTICS_ENGINE §2–§6): integer-percent rounding, the sample
 * states of §3, and trend direction (§4.3, §5).
 *
 * Pure functions over stored `score_result` sums — no clock, no network, no live config
 * (ANALYTICS_ENGINE §1). Integers only; `percent` is rounded half-up exactly once, here.
 */

/** Minimum sample for a reportable cell (§3.1; a product constant from PRD FR-D2). */
export const MIN_SAMPLE = 5;
/** Sessions a trend or consistency output needs (§3.4, §5). */
export const MIN_TREND_SESSIONS = 3;
/** `stable` band for direction (§4.3): a spread of at most this many percent points is stable. */
export const STABLE_SPREAD = 10;

/**
 * Round half-up to an integer percent (§6: "one documented rounding, applied once, in the backend").
 * @param {number} ratio 0..1
 * @returns {number} integer 0..100
 */
export function roundPercent(ratio) {
  return Math.round(ratio * 100);
}

/**
 * One cell of §3.2 in precedence order: an under-sampled cell is `insufficient_data` whatever its
 * ratio (`percent` is `null` iff the state is `insufficient_data`); a sampled all-zero result is
 * `zero_attainment` for attainment (TKP, earned 0) or `zero_correct` for accuracy (TWK/TIU,
 * correctCount 0); else `reportable`. `kind` is required because TKP scoring sets `correct: null`
 * for every question, so `correctCount` is always 0 there and cannot be used as an accuracy signal.
 * The numerator/denominator pair is always present, so no reader ever recovers the ratio.
 * @param {{earned: number, possible: number, answeredCount: number, correctCount: number}} bucket
 * @param {'accuracy' | 'attainment'} kind the metric kind of this cell (§2.1)
 * @returns {{percent: number | null, numerator: number, denominator: number, answeredCount: number,
 *   state: 'reportable' | 'insufficient_data' | 'zero_correct' | 'zero_attainment'}}
 */
export function metricOf(bucket, kind) {
  const zero = kind === 'attainment' ? bucket.earned === 0 : bucket.correctCount === 0;
  const state = bucket.answeredCount < MIN_SAMPLE
    ? 'insufficient_data'
    : zero
      ? (kind === 'attainment' ? 'zero_attainment' : 'zero_correct')
      : 'reportable';
  return {
    percent: state === 'insufficient_data' ? null : roundPercent(bucket.earned / bucket.possible),
    numerator: bucket.earned,
    denominator: bucket.possible,
    answeredCount: bucket.answeredCount,
    state,
  };
}

/**
 * Direction over an ordered percent series (§4.3): `stable` when the spread is at most
 * `STABLE_SPREAD`; `improving` when the last value exceeds the first and no later value falls
 * below an earlier one; `declining` symmetrically; `mixed` otherwise.
 * @param {number[]} percents integer percents, oldest first
 * @returns {'stable' | 'improving' | 'declining' | 'mixed'}
 */
export function directionOf(percents) {
  if (percents.length === 0) return 'stable';
  const first = percents[0];
  const last = percents[percents.length - 1];
  if (Math.max(...percents) - Math.min(...percents) <= STABLE_SPREAD) return 'stable';
  let improving = true;
  let declining = true;
  for (let i = 1; i < percents.length; i += 1) {
    if (percents[i] < percents[i - 1]) improving = false;
    if (percents[i] > percents[i - 1]) declining = false;
  }
  if (last > first && improving) return 'improving';
  if (last < first && declining) return 'declining';
  return 'mixed';
}
