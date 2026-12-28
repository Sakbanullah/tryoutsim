/**
 * Pure metric-state rules (ANALYTICS_ENGINE §2.1, §3.1–§3.2): TKP uses attainment and never the
 * accuracy `zero_correct` state, because TKP scoring leaves `correctCount` at 0 for every bucket.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metricOf } from '../src/domain/analytics-metrics.js';

test('attainment with earned > 0 is reportable even when correctCount is 0 (78ab7b3e)', () => {
  const cell = metricOf({ earned: 20, possible: 45, answeredCount: 9, correctCount: 0 }, 'attainment');
  assert.deepEqual(cell, {
    percent: 44, numerator: 20, denominator: 45, answeredCount: 9, state: 'reportable',
  });
});

test('attainment with earned 0 is zero_attainment, never zero_correct', () => {
  const cell = metricOf({ earned: 0, possible: 45, answeredCount: 9, correctCount: 0 }, 'attainment');
  assert.equal(cell.state, 'zero_attainment');
  assert.equal(cell.percent, 0);
});

test('accuracy with correctCount 0 is zero_correct, and under-sampled beats both', () => {
  assert.equal(metricOf({ earned: 20, possible: 45, answeredCount: 9, correctCount: 0 }, 'accuracy').state, 'zero_correct');
  const thin = metricOf({ earned: 0, possible: 25, answeredCount: 4, correctCount: 0 }, 'attainment');
  assert.equal(thin.state, 'insufficient_data');
  assert.equal(thin.percent, null);
});
