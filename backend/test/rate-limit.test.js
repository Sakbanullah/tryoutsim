/**
 * The per-learner write throttle (AUD-139): a burst passes, the sustained rate is capped, time refills the bucket, and
 * the map follows active learners rather than every key ever seen.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWriteThrottle } from '../src/http/rate-limit.js';

test('a burst passes, the next write is refused, and time refills', () => {
  let clock = 1_000;
  const throttle = createWriteThrottle({ ratePerSecond: 2, burst: 3, now: () => clock });
  assert.deepEqual([1, 2, 3].map(() => throttle.take('p')), [true, true, true]);
  assert.equal(throttle.take('p'), false, 'the burst is spent');

  clock += 500;
  assert.equal(throttle.take('p'), true, 'half a second refills one token at two per second');
  assert.equal(throttle.take('p'), false);
});

test('each learner has an independent bucket', () => {
  const throttle = createWriteThrottle({ ratePerSecond: 1, burst: 1 });
  assert.equal(throttle.take('a'), true);
  assert.equal(throttle.take('a'), false);
  assert.equal(throttle.take('b'), true, 'another learner is unaffected');
});

test('fresh keys cannot grow the map past maxKeys', () => {
  const clock = 1_000;
  const throttle = createWriteThrottle({ ratePerSecond: 10, burst: 1, now: () => clock, maxKeys: 3 });
  for (let index = 0; index < 50; index += 1) throttle.take(`fresh-${index}`);
  assert.equal(throttle.size(), 3, 'the least recently seen buckets are evicted');
});

test('the bucket map is bounded by dropping fully refilled entries', () => {
  let clock = 1_000;
  const throttle = createWriteThrottle({ ratePerSecond: 10, burst: 1, now: () => clock, maxKeys: 2 });
  throttle.take('k1');
  throttle.take('k2');
  clock += 1_000;
  throttle.take('k3');
  assert.equal(throttle.take('k1'), true, 'an idle bucket was dropped and starts full');
});
