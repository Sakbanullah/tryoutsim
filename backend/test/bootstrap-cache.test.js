/** A successful write clears the bootstrap snapshot; a refused one leaves it (AUD-10 follow-up). */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/errors.js';
import { createCache } from '../src/http/cache.js';
import { createRouter } from '../src/http/router.js';
import { createHttpServer } from '../src/http/server.js';

const silent = { info: () => {}, error: () => {} };

async function start(router, onMutation) {
  const server = createHttpServer({ router, logger: silent, onMutation });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}/api/v1`, close: () => new Promise((r) => server.close(r)) };
}

test('a 4xx write does not clear the snapshot', async () => {
  let loads = 0;
  const router = createRouter();
  const cache = createCache({ ttlMs: 60_000 });
  router.add('GET', '/slow', async () => ({ data: await cache.getOrLoad('k', async () => ({ n: (loads += 1) })) }));
  router.add('POST', '/refuse', async () => { throw new AppError('VALIDATION_FAILED', 'no'); });
  const { base, close } = await start(router, () => cache.clear());
  try {
    assert.deepEqual((await (await fetch(`${base}/slow`)).json()).data, { n: 1 });
    const refused = await fetch(`${base}/refuse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tryoutsim-client': '1' }, body: '{}' });
    assert.equal(refused.status, 400);
    assert.deepEqual((await (await fetch(`${base}/slow`)).json()).data, { n: 1 });
    assert.equal(loads, 1);
  } finally {
    await close();
  }
});

test('a successful write clears the snapshot', async () => {
  let loads = 0;
  const router = createRouter();
  const cache = createCache({ ttlMs: 60_000 });
  router.add('GET', '/slow', async () => ({ data: await cache.getOrLoad('k', async () => ({ n: (loads += 1) })) }));
  router.add('POST', '/write', async () => ({ status: 201, data: { ok: true } }));
  const { base, close } = await start(router, () => cache.clear());
  try {
    await fetch(`${base}/slow`);
    const wrote = await fetch(`${base}/write`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tryoutsim-client': '1' }, body: '{}' });
    assert.equal(wrote.status, 201);
    assert.deepEqual((await (await fetch(`${base}/slow`)).json()).data, { n: 2 });
    assert.equal(loads, 2);
  } finally {
    await close();
  }
});
