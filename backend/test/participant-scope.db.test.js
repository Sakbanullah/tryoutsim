/**
 * Participant ownership (AUD-136) against the real schema: one learner's history is invisible to another, a foreign
 * session is reported as missing, and the owner surface still sees every row.
 *
 * Runs against the isolated test database (`scripts/test-env.sh`); skipped when no database is set.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { listSessions, requireSession } from '../src/repositories/session.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';

/** Two participants, one package and two sessions owned by the first. */
async function fixture(prisma, tag) {
  await prisma.participant.createMany({
    data: [
      { id: `prt-${tag}-a`, tokenHash: `th-${tag}-a`, createdAt: '2026-12-26T09:00:00.000Z', lastSeenAt: '2026-12-26T09:00:00.000Z' },
      { id: `prt-${tag}-b`, tokenHash: `th-${tag}-b`, createdAt: '2026-12-26T09:00:00.000Z', lastSeenAt: '2026-12-26T09:00:00.000Z' },
    ],
  });
  await prisma.examConfig.create({
    data: {
      id: `cfg-${tag}`, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: null,
      itemCount: 1, twkCount: 1, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: 5, notice: `UNV-01 ${tag}`, scoringVersion: 1, configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const base = {
    examConfigId: `cfg-${tag}`, configVersion: 1, scoringVersion: 1, mode: 'tryout', packageId: `pkg-${tag}`, packageVersion: 1,
    rosterJson: '[]', status: 'submitted', activeMs: 0, runningSince: null, durationMs: null,
    startedAt: '2026-12-26T09:00:00.000Z', submittedAt: '2026-12-26T09:10:00.000Z',
  };
  await prisma.session.createMany({
    data: [
      { ...base, id: `ses-${tag}-a1`, participantId: `prt-${tag}-a` },
      { ...base, id: `ses-${tag}-a2`, participantId: `prt-${tag}-a` },
    ],
  });
  return { a: `prt-${tag}-a`, b: `prt-${tag}-b`, sessionIds: [`ses-${tag}-a1`, `ses-${tag}-a2`] };
}

test('a participant sees only their own history; another learner gets not-found', { skip: SKIP }, async (t) => {
  const db = connect(loadConfig());
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `${Date.now()}`;
  const fixtureIds = await fixture(prisma, tag);
  t.after(async () => {
    for (const id of fixtureIds.sessionIds) {
      await prisma.$queryRaw`SELECT tryoutsim.delete_session(${id})`.catch(() => undefined);
    }
    await prisma.package.deleteMany({ where: { id: `pkg-${tag}` } }).catch(() => undefined);
    await prisma.examConfig.deleteMany({ where: { id: `cfg-${tag}` } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { in: [fixtureIds.a, fixtureIds.b] } } }).catch(() => undefined);
    await db.close();
  });

  const own = await listSessions(prisma, { mode: null, status: null, from: null, to: null, participantId: fixtureIds.a });
  assert.deepEqual(own.map((row) => row.id).sort(), fixtureIds.sessionIds, 'both of this learner\'s sessions');

  const foreign = await listSessions(prisma, { mode: null, status: null, from: null, to: null, participantId: fixtureIds.b });
  assert.deepEqual(foreign, [], 'the other learner sees nothing');

  // The page is bounded and stable (AUD-137): limit/offset slice the same order the full read returns.
  const firstPage = await listSessions(prisma, { mode: null, status: null, from: null, to: null, participantId: fixtureIds.a, limit: 1, offset: 0 });
  const secondPage = await listSessions(prisma, { mode: null, status: null, from: null, to: null, participantId: fixtureIds.a, limit: 1, offset: 1 });
  assert.equal(firstPage.length, 1);
  assert.equal(secondPage.length, 1);
  assert.notEqual(firstPage[0].id, secondPage[0].id);
  assert.equal(secondPage[0].id, own[1].id, 'offset 1 continues the same order');

  const admin = await listSessions(prisma, { mode: null, status: null, from: null, to: null });
  assert.equal(admin.length >= 2, true, 'the owner surface still sees every session');

  assert.equal((await requireSession(prisma, fixtureIds.sessionIds[0], fixtureIds.a)).id, fixtureIds.sessionIds[0]);
  await assert.rejects(requireSession(prisma, fixtureIds.sessionIds[0], fixtureIds.b), (error) => {
    assert.equal(error.code, 'NOT_FOUND');
    return true;
  });

});
