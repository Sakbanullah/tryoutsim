/**
 * The analytics cache (AUD-138): a warm read is served from memory, concurrent misses share one build, a submit
 * invalidates the learner's entries, and the map stays bounded.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnalyticsCache } from '../src/repositories/analytics-cache.js';

test('a value is reused inside the TTL and rebuilt after it', async () => {
  let clock = 1_000;
  let builds = 0;
  const cache = createAnalyticsCache({ ttlMs: 100, now: () => clock });
  const build = async () => {
    builds += 1;
    return { builds };
  };

  assert.deepEqual(await cache.get('p:analytics', build), { builds: 1 });
  clock += 99;
  assert.deepEqual(await cache.get('p:analytics', build), { builds: 1 });
  assert.equal(builds, 1);

  clock += 2;
  assert.deepEqual(await cache.get('p:analytics', build), { builds: 2 });
});

test('concurrent misses share one build', async () => {
  let builds = 0;
  const cache = createAnalyticsCache();
  const build = async () => {
    builds += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return builds;
  };
  const [a, b, c] = await Promise.all([cache.get('k', build), cache.get('k', build), cache.get('k', build)]);
  assert.deepEqual([a, b, c], [1, 1, 1]);
  assert.equal(builds, 1);
});

test('a failed build is not cached, and invalidation is scoped by prefix', async () => {
  let clock = 1_000;
  let attempts = 0;
  const cache = createAnalyticsCache({ ttlMs: 60_000, now: () => clock });
  await assert.rejects(cache.get('a:analytics', async () => {
    attempts += 1;
    throw new Error('boom');
  }));
  assert.equal(attempts, 1);
  await cache.get('a:analytics', async () => 'ok');
  assert.equal(await cache.get('a:analytics', async () => 'rebuilt'), 'ok');

  cache.invalidatePrefix('a:');
  assert.equal(await cache.get('a:analytics', async () => 'fresh'), 'fresh');
});

test('the entry map stays bounded', async () => {
  const cache = createAnalyticsCache({ maxEntries: 2 });
  await cache.get('k1', async () => 1);
  await cache.get('k2', async () => 2);
  await cache.get('k3', async () => 3);
  assert.equal(await cache.get('k1', async () => 10), 10, 'the oldest entry was evicted');
  assert.equal(await cache.get('k3', async () => 30), 3, 'the newest is still cached');
});
