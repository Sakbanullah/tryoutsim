/**
 * TS-01 against the real PostgreSQL 18 schema: submit claims the session, reads the answers, scores and stores the
 * result in one transaction, so (a) of two concurrent submits only the winner's answers reach `score_result`, and
 * (b) a submit refused at the claim writes nothing.
 *
 * Skipped when `DATABASE_URL_APP` is absent or unreachable. The fixture is created here and removed here.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { approveConfig } from '../src/repositories/exam-config.js';
import { createSession, saveAnswer, submitSession } from '../src/repositories/session.js';
import { loadScoreResult } from '../src/repositories/score-result.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
/** The fixed acknowledgement set a provisional config requires (AUD-98). */
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);
/** How long a step may take before the test calls it a hang (a lock that never releases, not a slow machine). */
const DEADLINE_MS = 15_000;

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
 * Remove a fixture's session (through `delete_session`, which also removes `score_result`), approval, config, package
 * version, package, questions and competency.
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
 * One competency, three TWK questions, one provisional config pinned by the package, one package.
 * @param {any} prisma
 * @param {string} tag
 */
async function fixture(prisma, tag) {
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
  // Below every real config, so this fixture's teardown never hands the resolver's pick to another row.
  const configVersion = 1;
  await prisma.examConfig.create({
    data: {
      id: `cfg-${tag}`, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: 1,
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
      // Pinned: a shared test database may hold other TWK questions, and the race must be about this fixture's roster.
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 3, questionIds: [0, 1, 2].map((i) => `q-${tag}-${i}`) }),
      examConfigId: `cfg-${tag}`, examConfigVersion: configVersion,
    },
  });
  return { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version };
}

/**
 * Approved config, one open session, every roster question autosaved as `A`.
 * @param {any} prisma
 * @param {string} tag
 * @param {string[]} sessionIds teardown collector
 * @param {number} now session start, ms
 */
async function approvedSession(prisma, tag, sessionIds, now) {
  const created = await fixture(prisma, tag);
  await approveConfig(prisma, `cfg-${tag}`, { configId: `cfg-${tag}`, acknowledgedWarnings: ACKS }, new Date(now - 1000).toISOString());
  const { session } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  sessionIds.push(session.id);
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const roster = JSON.parse(snapshot.questionsJson).map((q) => q.questionId);
  for (const [i, questionId] of roster.entries()) {
    await saveAnswer(prisma, session.id, { questionId, selected: 'A', flagged: false, elapsedActiveMs: 0 }, now + i, new Date(now + i).toISOString());
  }
  return { session, roster };
}

/** `'answered'` when the AppError is a 409 `already_submitted`, `'won'` when the submit resolved. */
function outcomeOf(settled) {
  if (settled.status === 'fulfilled') return 'won';
  const error = settled.reason;
  assert.ok(error instanceof AppError, `an unexpected error, not the claim's refusal: ${error?.message}`);
  assert.equal(error.status, 409);
  assert.equal(error.details?.reason, 'already_submitted');
  return 'answered';
}

test("TS-01: one claim wins, and the stored score is the winner's answers", { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `t01${Date.now()}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });
  const now = Date.parse('2026-12-08T08:00:00.000Z');
  const { session, roster } = await approvedSession(prisma, tag, sessionIds, now);
  const [first] = roster;

  // Two submits start together: one carries a body that rewrites the first answer to `B`, the other scores the stored
  // `A`s. Exactly one claims the session, and the stored score must be that one's answers.
  const [bodySubmit, storedSubmit] = await Promise.allSettled([
    submitSession(prisma, session.id, [{ questionId: first, selected: 'B' }], now + 10, new Date(now + 10).toISOString()),
    submitSession(prisma, session.id, null, now + 10, new Date(now + 10).toISOString()),
  ]);
  assert.deepEqual([outcomeOf(bodySubmit), outcomeOf(storedSubmit)].sort(), ['answered', 'won'], 'exactly one submit claims the session');

  const rows = await prisma.$queryRaw`SELECT "byQuestionJson" FROM "score_result" WHERE "sessionId" = ${session.id}`;
  assert.equal(rows.length, 1, 'exactly one result row per session');
  const byQuestion = JSON.parse(rows[0].byQuestionJson);
  for (const question of roster) {
    const selected = bodySubmit.status === 'fulfilled' && question === first ? 'B' : 'A';
    assert.equal(byQuestion.find((q) => q.questionId === question).selected, selected, "the stored score is the winning submit's");
  }
  // The winner reads back what it wrote.
  const stored = await loadScoreResult(prisma, session.id);
  assert.deepEqual(stored.result.byQuestion, byQuestion);
});

test('TS-01: a submit refused at the claim writes no score result', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `t01${Date.now()}b`;
  /** @type {string[]} */
  const sessionIds = [];
  const { default: pg } = await import('pg');
  /** @type {import('pg').Client | null} */
  let other = null;
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await other?.end();
    await db.close();
  });
  const now = Date.parse('2026-12-08T09:00:00.000Z');
  const { session } = await approvedSession(prisma, tag, sessionIds, now);

  // A second submitter holds the session row, as if its claim were already in flight.
  other = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await other.connect();
  await other.query('BEGIN');
  await other.query('SELECT "id" FROM "session" WHERE "id" = $1 FOR UPDATE', [session.id]);

  let settled = false;
  const pending = within(submitSession(prisma, session.id, null, now + 10, new Date(now + 10).toISOString()), DEADLINE_MS)
    .finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(settled, false, 'the submit waits on the session row lock, not read past it');

  // The other submitter claims and commits; ours then must lose the claim and write nothing.
  await other.query(`UPDATE "session" SET "status" = 'submitted', "submittedAt" = $2 WHERE "id" = $1`, [session.id, new Date(now + 5).toISOString()]);
  await other.query('COMMIT');

  await assert.rejects(pending, (error) => error instanceof AppError && error.status === 409 && error.details?.reason === 'already_submitted');
  const rows = await prisma.$queryRaw`SELECT count(*)::int AS n FROM "score_result" WHERE "sessionId" = ${session.id}`;
  assert.equal(rows[0].n, 0, 'a losing submit leaves no orphan result');
});

/**
 * Resolve with `promise`, or reject once `ms` pass — so a missing lock release fails the test instead of hanging it.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
function within(promise, ms) {
  /** @type {NodeJS.Timeout} */
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return /** @type {Promise<T>} */ (Promise.race([promise, deadline])).finally(() => clearTimeout(timer));
}
