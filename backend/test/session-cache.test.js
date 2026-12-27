/**
 * Cached analytics follow the stored result (SEC-12): a deleted session must not keep serving the old snapshot, and a
 * failed delete must leave the cache alone.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from '../src/http/router.js';
import { createHttpServer } from '../src/http/server.js';
import { registerSessionRoutes } from '../src/routes/sessions.js';

const silent = { info: () => {}, error: () => {} };
const NOW = '2026-12-27T09:00:00.000Z';

/** Only the calls the delete path makes, plus a recording cache. */
function harness() {
  const sessions = [{ id: 's-a', participantId: 'a' }];
  const invalidated = [];
  return {
    invalidated,
    prisma: {
      session: {
        findUnique: async ({ where }) => sessions.find((row) => row.id === where.id) ?? null,
        findFirst: async ({ where }) =>
          sessions.find((row) => row.id === where.id && row.participantId === where.participantId) ?? null,
      },
      $queryRaw: async (_strings, id) => [{ deleted: sessions.some((row) => row.id === id) }],
    },
    analyticsCache: { invalidatePrefix: (prefix) => invalidated.push(prefix), getOrLoad: async (_k, load) => load() },
  };
}

async function serve(deps) {
  const router = createRouter();
  registerSessionRoutes(router, { prisma: /** @type {any} */ (deps.prisma), now: () => Date.parse(NOW), nowIso: () => NOW, analyticsCache: deps.analyticsCache });
  const server = createHttpServer({
    router,
    logger: silent,
    authorize: async (req) => {
      /** @type {any} */ (req).participantId = req.headers['x-test-participant'] ?? null;
      return true;
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { base: `http://127.0.0.1:${port}/api/v1`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('deleting a session drops the learner view and the owner view', async () => {
  const deps = harness();
  const { base, close } = await serve(deps);
  try {
    const response = await fetch(`${base}/sessions/s-a`, {
      method: 'DELETE',
      headers: { 'x-tryoutsim-client': '1', 'x-test-participant': 'a' },
    });
    assert.equal(response.status, 204);
    assert.deepEqual(deps.invalidated.sort(), ['a:', 'owner:']);
  } finally {
    await close();
  }
});

test('a delete that changed nothing leaves the cache untouched', async () => {
  const deps = harness();
  const { base, close } = await serve(deps);
  try {
    const response = await fetch(`${base}/sessions/missing`, {
      method: 'DELETE',
      headers: { 'x-tryoutsim-client': '1', 'x-test-participant': 'a' },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(deps.invalidated, []);
  } finally {
    await close();
  }
});
