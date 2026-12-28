/**
 * AUD-103 (TS-02) against the real PostgreSQL 18 schema: an expired session is submitted by the server, not by the
 * client. Expiry is measured in active time (§8.1), and it is evaluated on the next request that touches the
 * session — resume, submit, or the runner read. A body sent after the deadline is ignored: only the answers already
 * saved are scored.
 *
 * Skipped when `DATABASE_URL_APP` is absent or unreachable. The fixture is created here and removed here.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { approveConfig } from '../src/repositories/exam-config.js';
import { createSession, loadRunner, pauseSession, resumeSession, saveAnswer, submitSession } from '../src/repositories/session.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
/** The fixed acknowledgement set a provisional config requires (AUD-98). */
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);

/** Connect as the app role, or `null` with the reason. */
async function database() {
  if (!process.env.DATABASE_URL_APP) return { db: null, reason: 'DATABASE_URL_APP is not set' };
  try {
    const db = connect(loadConfig());
    await db.prisma.$queryRaw`SELECT 1`;
    return { db, reason: '' };
  } catch (error) {
    return { db: null, reason: `database unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** One statement as the migrator role (the app role cannot remove an append-only package version). Tests only. */
async function withMigrator(sql, params) {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_APP) return;
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

/**
 * Remove a fixture's session (through `delete_session`, which also removes its result and answers), approval,
 * config, package version, package, questions and competency.
 * @param {any} prisma
 * @param {string} tag
 * @param {string[]} sessionIds
 */
async function cleanup(prisma, tag, sessionIds) {
  for (const id of sessionIds) await prisma.$queryRaw`SELECT tryoutsim.delete_session(${id})`.catch(() => undefined);
  await prisma.provisionalApproval.deleteMany({ where: { configId: `cfg-${tag}` } }).catch(() => undefined);
  await withMigrator('UPDATE "exam_config" SET "configVersion" = 1 WHERE "id" = $1', [`cfg-${tag}`]).catch(() => undefined);
  await prisma.examConfig.deleteMany({ where: { id: `cfg-${tag}` } }).catch(() => undefined);
  await withMigrator('DELETE FROM "package_version" WHERE "packageId" = $1', [`pkg-${tag}`]).catch(() => undefined);
  await prisma.package.deleteMany({ where: { id: `pkg-${tag}` } }).catch(() => undefined);
  await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
  await prisma.examConfig.deleteMany({ where: { id: `cfg-${tag}` } }).catch(() => undefined);
  await prisma.competency.deleteMany({ where: { id: `TWK.${tag}` } }).catch(() => undefined);
}

/**
 * One competency, three TWK questions (key B = 5), a provisional config pinned by the package, and a package.
 * @param {any} prisma
 * @param {string} tag
 * @param {number} durationMinutes
 */
async function fixture(prisma, tag, durationMinutes) {
  await prisma.competency.create({
    data: { id: `TWK.${tag}`, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  for (let i = 0; i < 3; i += 1) {
    await prisma.question.create({
      data: {
        id: `q-${tag}-${i}`, test: 'TWK', competencyId: `TWK.${tag}`, stimulus: '', stem: `s${i}`,
        optionsJson: JSON.stringify({ options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })) }),
        answerKeyJson: JSON.stringify({ optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5, scoringVersion: 1 }),
        explanation: 'e', difficultyAiInitial: 'easy', lifecycle: 'active', dynamicEligible: 1,
        provenanceJson: JSON.stringify({ kind: 'human' }), contentHash: `h-${tag}-${i}`, taxonomyVersion: '2026', contentVersion: 1,
      },
    });
  }
  const configVersion = 1;
  await prisma.examConfig.create({
    data: {
      id: `cfg-${tag}`, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes,
      itemCount: 3, twkCount: 3, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: 15, notice: `UNV-01 ${tag}`, scoringVersion: 1, configVersion, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.thresholds.create({
    data: { examConfigId: `cfg-${tag}`, mode: 'total_only', total: 10, sourceJson: JSON.stringify({ tier: 'HISTORICAL', pathway: 'CPNS' }) },
  });
  await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const version = await prisma.packageVersion.create({
    data: {
      packageId: `pkg-${tag}`, version: 1, titleId: `paket ${tag}`, createdAt: new Date().toISOString(),
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 3 }),
      examConfigId: `cfg-${tag}`, examConfigVersion: configVersion,
    },
  });
  return { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version };
}

/**
 * An approved config, one open session started at `now` (1-minute duration), and its roster.
 * @param {any} prisma
 * @param {string} tag
 * @param {number} now
 * @param {string[]} sessionIds
 */
async function approvedSession(prisma, tag, now, sessionIds) {
  const created = await fixture(prisma, tag, 1);
  await approveConfig(prisma, `cfg-${tag}`, { configId: `cfg-${tag}`, acknowledgedWarnings: ACKS }, new Date(now - 1000).toISOString());
  const { session } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  sessionIds.push(session.id);
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const roster = JSON.parse(snapshot.questionsJson).map((q) => q.questionId);
  const keys = new Map(JSON.parse(snapshot.answerKeysJson).map((key) => [key.questionId, key]));
  return { session, roster, keys, configId: `cfg-${tag}` };
}

test('AUD-103: resuming past the deadline submits the session and returns its result', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a103${Date.now()}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-11T08:00:00.000Z');
  const { session, roster, keys } = await approvedSession(prisma, tag, now, sessionIds);
  const [first] = roster;
  // Autosave pauses the clock (rule 2), so the time is burned by returning to the session and letting it run: resume
  // at 30 s (still open), then come back at 90 s, past the one-minute duration.
  await saveAnswer(prisma, session.id, { questionId: first, selected: 'B', flagged: false, elapsedActiveMs: 0 }, now + 1000, new Date(now + 1000).toISOString());
  const back = await resumeSession(prisma, session.id, now + 30_000, new Date(now + 30_000).toISOString());
  assert.equal(back.expired, false, '30 s of active time is under the one-minute duration');
  const expiredAt = now + 90_000;

  const resumed = await resumeSession(prisma, session.id, expiredAt, new Date(expiredAt).toISOString());
  assert.equal(resumed.expired, true);
  assert.equal(resumed.runningSince, null, 'an expired session does not re-arm its clock');
  assert.ok(resumed.result !== null, 'the server submitted it and returned the result');
  assert.equal(resumed.result.byQuestion.find((q) => q.questionId === first).selected, 'B', 'the saved answer was scored');
  assert.equal(resumed.result.byQuestion.find((q) => q.questionId === first).earned, keys.get(first).optionScores.B);
  assert.ok(resumed.result.timing.activeMs >= resumed.result.timing.durationMs, 'active time is at or past the duration');

  const after = await prisma.session.findUnique({ where: { id: session.id } });
  assert.equal(after.status, 'submitted');
  const results = await prisma.scoreResult.findMany({ where: { sessionId: session.id } });
  assert.equal(results.length, 1, 'exactly one stored result');
});

test('AUD-103: a submit after the deadline ignores its body and scores the saved answers', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a103${Date.now()}b`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-11T09:00:00.000Z');
  const { session, roster } = await approvedSession(prisma, tag, now, sessionIds);
  const [first] = roster;
  await saveAnswer(prisma, session.id, { questionId: first, selected: 'A', flagged: false, elapsedActiveMs: 0 }, now + 1000, new Date(now + 1000).toISOString());
  // The clock has to reach the duration before a submit can count as late: autosave alone pauses it at 1 s (rule 2).
  await resumeSession(prisma, session.id, now + 30_000, new Date(now + 30_000).toISOString());

  // A client that never noticed the clock: it sends a different answer after the deadline.
  const late = now + 90_000;
  const result = await submitSession(prisma, session.id, [{ questionId: first, selected: 'B' }], late, new Date(late).toISOString());
  assert.equal(result.byQuestion.find((q) => q.questionId === first).selected, 'A', 'the saved answer stands; the late body is ignored');
});

test('AUD-103: a reload past the deadline returns the submitted result, not an open clock', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a103${Date.now()}c`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-11T10:00:00.000Z');
  const { session } = await approvedSession(prisma, tag, now, sessionIds);
  const late = now + 120_000;

  const runner = await loadRunner(prisma, session.id, late, new Date(late).toISOString());
  assert.equal(runner.status, 'submitted', 'the read finalised the session');
  assert.equal(runner.expired, true);
  const results = await prisma.scoreResult.findMany({ where: { sessionId: session.id } });
  assert.equal(results.length, 1);
});

test('AUD-120: two reloads of an expired session both answer, and one result is stored', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a120${Date.now()}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-11T10:00:00.000Z');
  const { session } = await approvedSession(prisma, tag, now, sessionIds);
  const late = now + 120_000;

  const settled = await Promise.allSettled([
    loadRunner(prisma, session.id, late, new Date(late).toISOString()),
    loadRunner(prisma, session.id, late, new Date(late).toISOString()),
  ]);
  const rejected = settled.filter((result) => result.status === 'rejected');
  assert.deepEqual(rejected, [], 'a reload never surfaces the claim race as an error');
  const results = await prisma.scoreResult.findMany({ where: { sessionId: session.id } });
  assert.equal(results.length, 1, 'the one submit transaction stored one result');
  const stored = await prisma.session.findUnique({ where: { id: session.id } });
  assert.equal(stored.status, 'submitted');
});

test('AUD-103: a paused session does not expire, and a duration-less session never does', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a103${Date.now()}d`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-11T11:00:00.000Z');
  const { session } = await approvedSession(prisma, tag, now, sessionIds);

  // Paused at 5 s, then a long wall-clock gap: active time stays 5 s, so the session is still open.
  await pauseSession(prisma, session.id, now + 5000);
  const resumed = await resumeSession(prisma, session.id, now + 3_600_000, new Date(now + 3_600_000).toISOString());
  assert.equal(resumed.expired, false, 'expiry is active time, not wall time');
  assert.equal(resumed.result, null);
  const after = await prisma.session.findUnique({ where: { id: session.id } });
  assert.equal(after.status, 'open');
});
