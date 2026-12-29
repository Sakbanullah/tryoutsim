/**
 * AUD-101 against the real PostgreSQL 18 schema: the answers a submit body carries are the final ones, so they are
 * written to `answer_sheet` before scoring. Re-score, `GET /sessions/:id/result` and the review therefore read the
 * submitted answers, not the ones the session last autosaved.
 *
 * Skipped when `DATABASE_URL_APP` is absent or unreachable. The fixture is created here and removed here.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { approveConfig } from '../src/repositories/exam-config.js';
import { createSession, loadReview, loadRunner, planRoster, rescoreSession, saveAnswer, submitSession } from '../src/repositories/session.js';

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
 * Remove a fixture's session (through `delete_session`, which also removes `score_result` and the answers),
 * approval, config, package version, package, questions and competency.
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
  await prisma.observedQuestionHistory.deleteMany({ where: { questionId: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
  await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
  await prisma.examConfig.deleteMany({ where: { id: `cfg-${tag}` } }).catch(() => undefined);
  await prisma.competency.deleteMany({ where: { id: `TWK.${tag}` } }).catch(() => undefined);
}

/**
 * One competency, three TWK questions (key B = 5, every other option 0), one provisional config pinned by the
 * package, one package.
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
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 3, competencyIds: [`TWK.${tag}`] }),
      examConfigId: `cfg-${tag}`, examConfigVersion: configVersion,
    },
  });
  return { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version };
}

test('AUD-101: the submit body\'s answers are persisted, scored and read back', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a101${Date.now()}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });

  const created = await fixture(prisma, tag);
  await approveConfig(prisma, `cfg-${tag}`, { configId: `cfg-${tag}`, acknowledgedWarnings: ACKS }, new Date(Date.now() - 1000).toISOString());
  const now = Date.parse('2026-12-08T10:00:00.000Z');
  const { session } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  sessionIds.push(session.id);
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const roster = JSON.parse(snapshot.questionsJson).map((q) => q.questionId);
  const [first, second] = roster;

  // Autosave leaves `first` at A (0 points) and `second` blank; the submit body is the final word: `first` = B
  // (5 points), `second` = C (0 points), and the third question stays blank.
  await saveAnswer(prisma, session.id, { questionId: first, selected: 'A', flagged: true, elapsedActiveMs: 0 }, now + 100, new Date(now + 100).toISOString());
  const submitted = await submitSession(prisma, session.id, [
    { questionId: first, selected: 'B' },
    { questionId: second, selected: 'C', flagged: true },
  ], now + 500, new Date(now + 500).toISOString());

  // The stored result is built from the body, not from the autosaved answer.
  assert.equal(submitted.byQuestion.find((q) => q.questionId === first).selected, 'B');
  assert.equal(submitted.byQuestion.find((q) => q.questionId === second).selected, 'C');
  // The score is the frozen key's, whatever it is: what matters is that it was computed on B, not on the autosaved A.
  const key = JSON.parse(snapshot.answerKeysJson).find((k) => k.questionId === first);
  assert.equal(submitted.byQuestion.find((q) => q.questionId === first).earned, key.optionScores.B, 'the submitted B is scored from the key');

  // The answers themselves are now in `answer_sheet`.
  const rows = await prisma.answerSheet.findMany({ where: { sessionId: session.id } });
  const byId = new Map(rows.map((row) => [row.questionId, row]));
  assert.equal(byId.get(first).selectedOption, 'B', 'the submitted answer replaced the autosaved one');
  assert.equal(byId.get(second).selectedOption, 'C', 'the submitted answer for a never-autosaved question was inserted');
  assert.equal(byId.get(second).flagged, 1);
  assert.equal(byId.get(first).flagged, 1, 'a body that omits flagged keeps the stored flag');
  assert.equal(byId.size, 2, 'the untouched question keeps no row, as on autosave');

  // AUD-119: the derived repeat index now records the answers, so the next selection can see them.
  const history = await prisma.observedQuestionHistory.findMany({
    where: { questionId: { in: [first, second, roster[2]] } },
    orderBy: { questionId: 'asc' },
  });
  assert.deepEqual(history.map((row) => row.questionId), [first, second].sort(), 'only a non-blank answer is counted');
  assert.ok(history.every((row) => row.answerCount === 1), 'first answer of each question');
  assert.ok(history.every((row) => row.lastAnsweredAt === new Date(now + 500).toISOString()), 'the submit time is the LRU key');
  // The selector reads the index on its next call. Restricting the bank to this fixture's competency keeps the
  // assertion about the two answered questions, not whatever else the shared database holds (AUD-31).
  const config = await prisma.examConfig.findUnique({ where: { id: `cfg-${tag}` } });
  const next = await planRoster(
    prisma,
    { kind: 'submateri', test: 'TWK', competencyIds: [`TWK.${tag}`], itemCount: 3 },
    config,
  );
  assert.equal(next.selected.length, 3);
  assert.equal(next.repeatCount, 2, 'the selector now sees two answered questions');
  assert.equal(next.selected[0].questionId, roster[2], 'the unseen question is taken first');
  // The stored time is the server clock reading, not a client value (§8.1 rule 2).
  assert.equal(byId.get(first).answerTimestampMs, submitted.timing.activeMs);
  assert.equal(byId.get(first).elapsedActiveMs, submitted.timing.activeMs);

  // A read path sees the final answers: the runner and the review both read `answer_sheet`.
  const runner = await loadRunner(prisma, session.id, now + 600);
  assert.equal(runner.questions.find((q) => q.questionId === first).selected, 'B');
  assert.equal(runner.questions.find((q) => q.questionId === second).selected, 'C');
  const review = await loadReview(prisma, session.id, roster.join(','));
  assert.equal(review.questions.find((q) => q.questionId === first).selected, 'B');

  // Re-scoring reads the persisted sheet, so it agrees with the stored result instead of the old autosave.
  const rescored = await rescoreSession(prisma, session.id, now + 700, new Date(now + 700).toISOString());
  assert.deepEqual(rescored.byQuestion, submitted.byQuestion, 'a re-score of the persisted answers is identical, not a change');
});

test('AUD-101: a submit whose body fails validation writes no answers and leaves the session open', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a101${Date.now()}b`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });

  const created = await fixture(prisma, tag);
  await approveConfig(prisma, `cfg-${tag}`, { configId: `cfg-${tag}`, acknowledgedWarnings: ACKS }, new Date(Date.now() - 1000).toISOString());
  const now = Date.parse('2026-12-08T11:00:00.000Z');
  const { session } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  sessionIds.push(session.id);

  // The selected letter is legal on the wire but not one this question offers: the number is refused by the snapshot.
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const roster = JSON.parse(snapshot.questionsJson).map((q) => q.questionId);
  const narrowed = await prisma.answerSheet.findMany({ where: { sessionId: session.id } });
  assert.equal(narrowed.length, 0);

  await assert.rejects(
    submitSession(prisma, session.id, [{ questionId: 'q-not-in-this-session', selected: 'A' }], now + 100, new Date(now + 100).toISOString()),
    (error) => error.code === 'VALIDATION_FAILED' && error.status === 400,
  );
  const after = await prisma.session.findUnique({ where: { id: session.id } });
  assert.equal(after.status, 'open', 'the whole submit rolled back');
  const rows = await prisma.answerSheet.findMany({ where: { sessionId: session.id } });
  assert.equal(rows.length, 0, 'no answer was written');
  const results = await prisma.scoreResult.findMany({ where: { sessionId: session.id } });
  assert.equal(results.length, 0);
  assert.ok(roster.length >= 1);
});

test('AUD-102: an option letter the frozen question does not offer is refused at the boundary', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `a102${Date.now()}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(prisma, tag, sessionIds);
    await db.close();
  });

  const created = await fixture(prisma, tag);
  const now = Date.parse('2026-12-08T12:00:00.000Z');
  const { session } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  sessionIds.push(session.id);
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const questions = JSON.parse(snapshot.questionsJson);
  const [first] = questions.map((q) => q.questionId);
  // The route only knows A–E. Pick a letter the question does not offer: the snapshot's own keys are the authority.
  const offered = new Set(questions[0].optionKeys ?? []);
  const foreign = ['A', 'B', 'C', 'D', 'E'].find((letter) => !offered.has(letter));

  if (foreign === undefined) {
    // Every A–E letter is offered, so this fixture cannot express the case; the route-level duplicate test still runs.
    t.diagnostic('this question offers every A–E letter; the enum case is covered by the route tests');
    return;
  }
  await assert.rejects(
    submitSession(prisma, session.id, [{ questionId: first, selected: foreign }], now + 100, new Date(now + 100).toISOString()),
    (error) => error.code === 'VALIDATION_FAILED' && error.details.fields.some((f) => f.rule === 'enum'),
  );
  const after = await prisma.session.findUnique({ where: { id: session.id } });
  assert.equal(after.status, 'open');
  const rows = await prisma.answerSheet.findMany({ where: { sessionId: session.id } });
  assert.equal(rows.length, 0, 'nothing was written');
});
