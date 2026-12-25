/**
 * The participant reaches the route (AUD-136): the session route reads the identity the auth boundary put on the
 * request, and a session owned by another participant is refused as missing. No database: the two Prisma calls the
 * ownership check and the delete need are faked.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from '../src/http/router.js';
import { createHttpServer } from '../src/http/server.js';
import { registerSessionRoutes } from '../src/routes/sessions.js';

const silent = { info: () => {}, error: () => {} };
const NOW = '2026-12-26T09:00:00.000Z';

/** The ownership check and the sanctioned delete, in memory. */
function fakePrisma() {
  const sessions = [
    { id: 's-a', participantId: 'a' },
    { id: 's-b', participantId: 'b' },
  ];
  const deleted = [];
  return {
    deleted,
    session: {
      findUnique: async ({ where }) => sessions.find((row) => row.id === where.id) ?? null,
      findFirst: async ({ where }) => sessions.find((row) => row.id === where.id && row.participantId === where.participantId) ?? null,
    },
    $queryRaw: async (_strings, id) => {
      deleted.push(id);
      return [{ deleted: true }];
    },
  };
}

/** A server whose boundary reads the participant from a test header, as the real one reads a cookie. */
async function serve(prisma) {
  const router = createRouter();
  registerSessionRoutes(router, { prisma: /** @type {any} */ (prisma), now: () => Date.parse(NOW), nowIso: () => NOW });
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

/** DELETE with the participant header and the client header the server requires. */
async function remove(base, id, participant) {
  const headers = { 'x-tryoutsim-client': '1' };
  if (participant !== undefined) headers['x-test-participant'] = participant;
  return (await fetch(`${base}/sessions/${id}`, { method: 'DELETE', headers })).status;
}

test('a session is deletable by its owner and missing for another participant', async () => {
  const prisma = fakePrisma();
  const { base, close } = await serve(prisma);
  try {
    assert.equal(await remove(base, 's-a', 'a'), 204);
    assert.deepEqual(prisma.deleted, ['s-a']);
    assert.equal(await remove(base, 's-b', 'a'), 404, 'a foreign session is not confirmed to exist');
    assert.deepEqual(prisma.deleted, ['s-a'], 'the refused delete never ran');
    assert.equal(await remove(base, 's-b', 'b'), 204);
  } finally {
    await close();
  }
});
