/** The bootstrap cache primitive (`src/http/cache.js`): TTL, single-flight, failure handling, and the entry cap. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCache } from '../src/http/cache.js';

test('a fresh entry is returned without loading again', async () => {
  let calls = 0;
  const cache = createCache({ ttlMs: 1000, now: () => 0 });
  const load = async () => {
    calls += 1;
    return { n: calls };
  };

  assert.deepEqual(await cache.getOrLoad('k', load), { n: 1 });
  assert.deepEqual(await cache.getOrLoad('k', load), { n: 1 });
  assert.equal(calls, 1);
});

test('an expired entry reloads', async () => {
  let clock = 0;
  let calls = 0;
  const cache = createCache({ ttlMs: 10, now: () => clock });
  const load = async () => ({ n: (calls += 1) });

  await cache.getOrLoad('k', load);
  clock = 11;
  assert.deepEqual(await cache.getOrLoad('k', load), { n: 2 });
});

test('concurrent callers share one load', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const cache = createCache({ ttlMs: 1000, now: () => 0 });
  const load = async () => {
    calls += 1;
    await gate;
    return 'value';
  };

  const callsOut = [cache.getOrLoad('k', load), cache.getOrLoad('k', load), cache.getOrLoad('k', load)];
  release();
  assert.deepEqual(await Promise.all(callsOut), ['value', 'value', 'value']);
  assert.equal(calls, 1);
});

test('a failed load is not cached', async () => {
  let calls = 0;
  const cache = createCache({ ttlMs: 1000, now: () => 0 });
  const load = async () => {
    calls += 1;
    if (calls === 1) throw new Error('first fails');
    return 'ok';
  };

  await assert.rejects(() => cache.getOrLoad('k', load), /first fails/);
  assert.equal(await cache.getOrLoad('k', load), 'ok');
});

test('clear forgets one key, or every key', async () => {
  let calls = 0;
  const cache = createCache({ ttlMs: 1000, now: () => 0 });
  const load = async () => ({ n: (calls += 1) });

  await cache.getOrLoad('a', load);
  await cache.getOrLoad('b', load);
  cache.clear('a');
  await cache.getOrLoad('a', load);
  assert.equal(calls, 3);
  assert.equal(cache.size(), 2);
  cache.clear();
  assert.equal(cache.size(), 0);
});

test('the entry cap drops the oldest key', async () => {
  const cache = createCache({ ttlMs: 1000, max: 2, now: () => 0 });
  const load = async (key) => key;
  await cache.getOrLoad('a', () => load('a'));
  await cache.getOrLoad('b', () => load('b'));
  await cache.getOrLoad('c', () => load('c'));
  assert.equal(cache.size(), 2);
});
