/**
 * D2 self-check against the real PostgreSQL 18 schema: session creation freezes a snapshot and a tryout duration,
 * autosave moves the clock, submit stores exactly one result whose verdict follows the approval, `score_result`
 * cannot be rewritten (T-7), and the delete function is the only removal path.
 *
 * AUD-85 (verdict-only re-score through the function) and AUD-87 (config resolution pinned / fallback / resolved).
 *
 * Skipped when `DATABASE_URL_APP` is absent or unreachable; the skip is reported, never a silent pass. Every fixture
 * is created by this test and removed through `tryoutsim.delete_session` (plus its own config/package rows).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { approveConfig } from '../src/repositories/exam-config.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { AppError } from '../src/errors.js';
import { loadScoreResult } from '../src/repositories/score-result.js';
import { createSession, deleteSession, loadResult, loadRunner, rescoreSession, saveAnswer, submitSession } from '../src/repositories/session.js';
import { createPurgeService } from '../src/repositories/purge.js';

import { assertUsableConfigRemains, deleteGuarded, demoteThenDeleteConfigs, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
/** The fixed acknowledgement set a provisional config requires (AUD-98). */
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);

/**
 * A plain `pg` connection as the migrator, for fixture writes the app role is forbidden (append-only tables, the
 * one-time package pin). Tests only; the runtime never holds this URL.
 * @returns {Promise<{execute: (sql: string, params: unknown[]) => Promise<void>, end: () => Promise<void>}>}
 */
async function migratorConnection() {
  const { default: pg } = await import('pg');
  // The CI job exports a single migrator URL; fall back to the app URL so local `test-env.sh` still works.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  return {
    execute: async (sql, params) => { await client.query(sql, params); },
    client,
    end: () => client.end(),
  };
}

/**
 * Remove a fixture's rows. Append-only tables (`provisional_approval`, `package_version`) take the migrator
 * connection: the app role is deliberately forbidden to change them, so a test cannot "clean up" as the app.
 * @param {{execute: (sql: string, params: unknown[]) => Promise<void>}} migrator
 * @param {import('../src/generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} tag fixture tag
 * @param {{sessionIds?: string[], configIds?: string[]}} ids
 */
async function cleanupFixture(migrator, prisma, tag, { sessionIds = [], configIds = [] }) {
  for (const id of sessionIds) await prisma.$queryRaw`SELECT tryoutsim.delete_session(${id})`.catch(() => undefined);
  // One transaction under the resolution lock: approvals then configs, and no commit that empties the usable set.
  await migrator.client.query('BEGIN');
  try {
    await lockExamConfigs(migrator.client);
    // `provisional_approval` is append-only: step its guard over for this fixture's rows only, then put it back. The
    // modes are recorded, never assumed, and a missing trigger changes nothing.
    const { rows: [guard] } = await migrator.client.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.provisional_approval'::regclass AND tgname = 'provisional_approval_append_only'`,
    );
    if (guard) await migrator.client.query('ALTER TABLE "public"."provisional_approval" DISABLE TRIGGER "provisional_approval_append_only"');
    await migrator.client.query('DELETE FROM "provisional_approval" WHERE "configId" = ANY($1::text[])', [configIds]);
    if (guard) {
      await migrator.client.query(`ALTER TABLE "public"."provisional_approval" ENABLE ${guard.tgenabled === 'O' ? 'ORIGIN' : 'ALWAYS'} TRIGGER "provisional_approval_append_only"`);
    }
    // `basis_ref` and `thresholds` cascade with the config; the approval guard is back before this runs.
    await demoteThenDeleteConfigs(migrator.client, configIds);
    await assertUsableConfigRemains(migrator.client, configIds);
    await migrator.client.query('COMMIT');
  } catch (error) {
    await migrator.client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  // `package_version` is append-only: the guard is stepped over for this fixture's rows only, in one transaction.
  await deleteGuarded(migrator.client, 'package_version', 'package_version_append_only', '"packageId" = $1', [`pkg-${tag}`]).catch(() => undefined);
  await prisma.package.deleteMany({ where: { id: `pkg-${tag}` } }).catch(() => undefined);
  await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
  await prisma.competency.deleteMany({ where: { id: `TWK.${tag}` } }).catch(() => undefined);
}

/** The purge service over the test connection, created by `database()`; the fixture reset uses it. */
let purgePkg = /** @type {ReturnType<typeof createPurgeService> | null} */ (null);

/** Connect as the app role, or `null` with the reason. */
async function database() {
  if (!process.env.DATABASE_URL_APP) return { db: null, reason: 'DATABASE_URL_APP is not set' };
  try {
    const config = loadConfig();
    const db = connect(config);
    await db.prisma.$queryRaw`SELECT 1`;
    // The fixture reset below may purge a package left by an interrupted run; that purge steps over the append-only
    // guards, which is the same bypass the fresh-start route uses.
    purgePkg = createPurgeService({ pool: db.pool, isJobRunning: () => false, logger: console });
    return { db, reason: '' };
  } catch (error) {
    return { db: null, reason: `database unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The id of a question the session actually serves. The roster is picked by the bank's availability, so a fixture's
 * own question is not guaranteed to be in it; an answer must name one that is, or the autosave is refused.
 * @param {{questions: Array<{questionId: string}>}} runner
 * @returns {string}
 */
function rosterQ(runner) {
  return runner.questions[0].questionId;
}

/**
 * Insert a self-contained fixture: one competency, N TWK questions, one provisional config with a threshold, one
 * package. Ids carry `tag` so parallel runs never collide.
 * @param {any} prisma
 * @param {{tag: string, state?: string}} input
 */
async function fixture(prisma, { tag, state = 'provisional' }) {
  const configId = `cfg-${tag}`;
  // A run killed before its teardown leaves these rows behind. Delete whatever this fixture owns, through the schema's
  // own delete function (the app role holds no DELETE grant on the tables it owns nothing of), so a stale run's
  // competency cannot collide with this one's create — a P2002 that named nothing and skipped the test.
  const stale = await prisma.package.findUnique({ where: { id: `pkg-${tag}` } });
  if (stale !== null) await /** @type {NonNullable<typeof purgePkg>} */ (purgePkg).purge({ scope: 'package', targetIds: [`pkg-${tag}`], allowTriggerBypass: true });
  await prisma.question.deleteMany({ where: { competencyId: `TWK.${tag}` } });
  await prisma.examConfig.deleteMany({ where: { id: configId } });
  // Competencies are fixture data the app role never deletes, so each run names its own: a stale row from an
  // interrupted run cannot be reused, and its questions never leak into this run's roster.
  const competencyId = `TWK.${tag}-${randomUUID().slice(0, 8)}`;
  await prisma.competency.create({
    data: { id: competencyId, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  for (let i = 0; i < 3; i += 1) {
    await prisma.question.create({
      data: {
        id: `q-${tag}-${i}`, test: 'TWK', competencyId, stimulus: '', stem: `s${i}`,
        optionsJson: JSON.stringify({ options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })) }),
        answerKeyJson: JSON.stringify({ optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5, scoringVersion: 1 }),
        explanation: 'e', difficultyAiInitial: 'easy', lifecycle: 'active', dynamicEligible: 1,
        provenanceJson: JSON.stringify({ kind: 'human' }), contentHash: `h-${tag}-${i}`, taxonomyVersion: '2026', contentVersion: 1,
      },
    });
  }
  // `configVersion` 1 keeps the fixture below every real config: a delete that would hand the resolver's pick to
  // another row is refused, and a fixture claiming the pick would fail every teardown that deletes it.
  await prisma.examConfig.create({
    data: {
      id: configId, pathway: 'CPNS', examYear: 2026, state, dataProvenance: 'seed', durationMinutes: 1,
      itemCount: 3, twkCount: 3, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: 15, notice: 'UNV-01 uji', scoringVersion: 1, configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.thresholds.create({
    data: { examConfigId: configId, mode: 'total_only', total: 10, sourceJson: JSON.stringify({ tier: 'HISTORICAL', pathway: 'CPNS' }) },
  });
  await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const cv = 1;
  const version = await prisma.packageVersion.create({
    data: {
      packageId: `pkg-${tag}`, version: 1, titleId: `paket ${tag}`, createdAt: new Date().toISOString(),
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 3, competencyIds: [competencyId] }),
      // Pin the fixture's own config (CPNS_2026_REGULATIONS §4.2.1 order 1). Order 2 is a global "newest usable
      // config" and would let tests running in parallel, or rows left by earlier runs, win the binding.
      examConfigId: configId, examConfigVersion: cv,
    },
  });
  return {
    configId,
    pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null },
    version,
  };
}

test('session: snapshot, tryout duration, autosave clock, submit verdict follows the approval', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2s${Date.now()}-${process.pid}`;
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  // Registered before the fixture: a failing assertion must still clean up (no rows leak into later runs).
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds, configIds: [`cfg-${tag}`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });

  const now = Date.parse('2026-11-10T08:00:00.000Z');
  const { session, snapshotVersion, configResolution } = await createSession(prisma, created, 'tryout', new Date(now).toISOString());
  assert.match(snapshotVersion, /^s1-/);
  assert.equal(configResolution, 'pinned', 'the fixture pins its own config (order 1)');
  sessionIds.push(session.id);
  assert.equal(session.durationMs, 60_000, 'tryout duration is the config duration');

  const saved = await saveAnswer(prisma, session.id, { questionId: rosterQ(await loadRunner(prisma, session.id, now)), selected: 'B', flagged: false, elapsedActiveMs: 1000 }, now + 1000, new Date(now + 1000).toISOString());
  assert.equal(saved.activeMs, 1000);

  await approveConfig(prisma, created.configId, { configId: created.configId, acknowledgedWarnings: ACKS }, new Date(now + 2000).toISOString());
  const scoredAt = new Date(now + 3000).toISOString();
  const result = await submitSession(prisma, session.id, null, now + 3000, scoredAt);
  // The served question is not necessarily this fixture's (another TWK question may hold the slot), so the per-test
  // outcome is not fixed; what a verdict on the fixture's own config fixes is the rule set it is judged by.
  assert.ok(result.total.earned >= 0 && result.total.earned <= result.total.possible);
  // §8.1 rule 2: the autosave stored the active time and stopped the clock, so the 2 s between save and submit are not
  // accumulated. `timing` is computed once, at scoring, from the frozen clock.
  assert.deepEqual(result.timing, { activeMs: 1000, durationMs: 60_000 }, 'timing is computed once, at scoring');
  assert.equal(result.scoredAt, scoredAt);
  assert.equal(result.withheld, null, 'a verdict was authorized');
  assert.deepEqual(result.packageBinding.packageId, `pkg-${tag}`);
  assert.equal(result.verdict.mode, 'total_only', 'the verdict uses the fixture config threshold set');
  assert.equal(result.approval.approvedBy, 'local-user');

  const stored = await loadResult(prisma, session.id);
  assert.deepEqual(stored, result, 'the stored result is returned verbatim, never recomputed');
  assert.deepEqual(await rescoreSession(prisma, session.id, now + 4000, new Date(now + 4000).toISOString()), result, 'idempotent');

  const [row] = await prisma.$queryRaw`SELECT count(*)::int AS n FROM "score_result" WHERE "sessionId" = ${session.id}`;
  assert.equal(row.n, 1);
  // AUD-88: `timing`, `withheld` and `scoredAt` are read back from the row, not recomputed.
  const storedRow = await loadScoreResult(prisma, session.id);
  assert.deepEqual(storedRow.result.timing, result.timing);
  assert.equal(storedRow.result.withheld, null);
  assert.equal(storedRow.result.scoredAt, scoredAt);
  await assert.rejects(
    prisma.$executeRaw`UPDATE "score_result" SET "totalJson" = '{}' WHERE "sessionId" = ${session.id}`,
    (error) => error.code === 'P2010',
    'T-7 (or the missing grant) refuses a score-column rewrite',
  );

  assert.equal(await deleteSession(prisma, session.id), true, 'deletion goes through the function');
  assert.equal(await deleteSession(prisma, session.id), false, 'a second call reports nothing');
});

test("autosave: a question stores the session clock, not the client value", { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2e${Date.now()}`;
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds, configIds: [`cfg-${tag}`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });

  const now = Date.parse('2026-11-10T10:00:00.000Z');
  const iso = (offset) => new Date(now + offset).toISOString();
  const { session } = await createSession(prisma, created, 'tryout', iso(0));
  sessionIds.push(session.id);
  const [first, second] = (await loadRunner(prisma, session.id, now)).questions.map((q) => q.questionId);

  // The body value is client-supplied; the row stores the server's clock reading instead.
  await saveAnswer(prisma, session.id, { questionId: first, selected: 'B', flagged: false, elapsedActiveMs: 9_999_999 }, now + 1_000, iso(1_000));
  await saveAnswer(prisma, session.id, { questionId: second, selected: 'A', flagged: false, elapsedActiveMs: 9_999_999 }, now + 1_000, iso(1_000));

  const rows = await prisma.answerSheet.findMany({ where: { sessionId: session.id } });
  const runner = await loadRunner(prisma, session.id, now + 1_000);
  const stored = (questionId) => rows.find((row) => row.questionId === questionId);
  assert.equal(stored(first).elapsedActiveMs, 1_000, 'a body value cannot set the stored time (9999999 is ignored)');
  assert.equal(stored(second).elapsedActiveMs, 1_000, "another question reads the same clock, not the first one's remainder");
  assert.equal(stored(first).answerTimestampMs, 1_000, 'the timestamp is the same clock reading');
  assert.equal(runner.questions.find((q) => q.questionId === first).elapsedActiveMs, 1_000, 'the runner reports the stored reading');
});
test('AUD-85: verdict-only re-score adds a withheld verdict through the function, never by UPDATE', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2v${Date.now()}`;
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds, configIds: [`cfg-${tag}`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });

  const now = Date.parse('2026-11-10T09:00:00.000Z');
  const at = (offset) => new Date(now + offset).toISOString();
  const { session } = await createSession(prisma, created, 'tryout', at(0));
  sessionIds.push(session.id);
  await saveAnswer(prisma, session.id, { questionId: rosterQ(await loadRunner(prisma, session.id, now)), selected: 'B', flagged: false, elapsedActiveMs: 500 }, now + 500, at(500));

  const withheld = await submitSession(prisma, session.id, null, now + 1000, at(1000));
  assert.equal(withheld.verdict, null, 'no approval: the verdict is withheld');
  assert.equal(withheld.withheld.code, 'APPROVAL_MISSING');

  const scored = await rescoreSession(prisma, session.id, now + 2000, at(2000));
  assert.deepEqual(scored, withheld, 'still withheld: the score stands, nothing rewritten');

  await approveConfig(prisma, created.configId, { configId: created.configId, acknowledgedWarnings: ACKS }, at(3000));
  const withVerdict = await rescoreSession(prisma, session.id, now + 4000, at(4000));
  assert.deepEqual(withVerdict.total, withheld.total, 'the score is the one the withheld result already holds');
  assert.equal(withVerdict.verdict.mode, 'total_only');
  assert.equal(withVerdict.withheld, null);
  assert.equal(withVerdict.approval.approvedByUserAt, at(3000));
  assert.deepEqual(withVerdict.timing, withheld.timing, 'evidence untouched');
  assert.equal(withVerdict.scoredAt, withheld.scoredAt, 'scoredAt untouched');
  assert.equal(withVerdict.snapshotVersion, withheld.snapshotVersion);

  const [again] = await prisma.$queryRaw`SELECT tryoutsim.add_session_verdict(${session.id}, '{"mode":"none"}'::jsonb, NULL, NULL) AS "added"`;
  assert.equal(again.added, false, 'a row that already carries a verdict refuses a second one');
  assert.deepEqual(await rescoreSession(prisma, session.id, now + 5000, at(5000)), withVerdict, 'idempotent once a verdict exists');
});

test('AUD-87: createSession resolves the version pin first, else the latest usable CPNS config', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2p${Date.now()}`;
  /** @type {string[]} */
  const sessions = [];
  const migrator = await migratorConnection();
  // Registered before any write; the pin lives on an append-only table, so cleanup runs as the migrator.
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds: sessions, configIds: [`cfg-${tag}`, `cfg-${tag}-pin`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });
  const pinnedId = `${created.configId}-pin`;
  // Once a pin's version no longer matches, resolution falls back to the newest usable config — which belongs to the
  // seeded database, not to this test. The pin row only has to exist and be resolvable; cleanup removes it by id.
  const pinned = await prisma.examConfig.findUnique({ where: { id: created.configId } });
  await prisma.examConfig.create({ data: {
    ...pinned, id: pinnedId, configVersion: 1, regulatoryBasisHash: `rh-${tag}-pin`,
  } });


  const pin = async (examConfigId, examConfigVersion) => {
    // `package_version` is immutable (T-9; PACKAGE_SPECIFICATION §5 "every save creates a new version"), so a pin is
    // a new version row, never an UPDATE of the current one.
    const current = await prisma.packageVersion.findFirst({ where: { packageId: `pkg-${tag}` }, orderBy: { version: 'desc' } });
    const version = current.version + 1;
    await prisma.packageVersion.create({ data: {
      packageId: `pkg-${tag}`, version, titleId: current.titleId, createdAt: new Date().toISOString(),
      definitionJson: current.definitionJson, examConfigId, examConfigVersion,
    } });
    const row = await prisma.packageVersion.findUnique({ where: { packageId_version: { packageId: `pkg-${tag}`, version } } });
    return { pkg: created.pkg, version: row };
  };

  const at = new Date().toISOString();
  const pinnedRun = await createSession(prisma, await pin(pinnedId, 1), 'tryout', at);
  sessions.push(pinnedRun.session.id);
  assert.equal(pinnedRun.configResolution, 'pinned');
  assert.equal(pinnedRun.session.examConfigId, pinnedId);

  const stale = await pin(pinnedId, 99);
  const fallbackRun = await createSession(prisma, stale, 'tryout', at);
  sessions.push(fallbackRun.session.id);
  assert.equal(fallbackRun.configResolution, 'fallback', 'the pin no longer matches a usable config');
  // Order 2 is "the newest usable CPNS config" across the whole database, so which row wins is not this test's
  // business; what matters is that the unusable pin did not bind and that a real config did.
  assert.notEqual(fallbackRun.session.examConfigId, pinnedId, 'an unusable pin is never bound');
  const bound = await prisma.examConfig.findUnique({ where: { id: fallbackRun.session.examConfigId } });
  assert.equal(bound?.dataProvenance, 'seed', 'the fallback binds a usable seed config');

  const unpinned = await createSession(prisma, await pin(null, null), 'tryout', at);
  sessions.push(unpinned.session.id);
  assert.equal(unpinned.configResolution, 'resolved');
});

test('runner payload carries the frozen question content the screen renders (B2)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2r${Date.now()}`;
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessions = [];
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds: sessions, configIds: [`cfg-${tag}`, `cfg-${tag}-pin`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });
  const { session } = await createSession(prisma, created, 'tryout', new Date().toISOString());
  sessions.push(session.id);

  const runner = await loadRunner(prisma, session.id, Date.now());
  // What this test pins is that the payload carries the frozen content, not a live re-read: every served question's
  // content equals the snapshot's, and the run's own questions are among those served (checked from the snapshot).
  const snapshot = await prisma.sessionSnapshot.findUnique({ where: { sessionId: session.id } });
  const frozen = JSON.parse(snapshot.questionsJson);
  const byId = new Map(frozen.map((q) => [q.questionId, q]));
  assert.equal(runner.questions.length, 3);
  for (const served of runner.questions) {
    const row = byId.get(served.questionId);
    assert.ok(row, 'every served question is in the snapshot');
    assert.equal(served.stem, row.stem, 'the runner renders the frozen stem');
    assert.equal(served.provenanceKind, row.provenanceKind, 'provenance comes from the question that was frozen');
    assert.equal(served.difficulty, row.difficulty, 'the frozen difficulty, not a live read');
  }
  assert.ok(frozen.some((q) => q.questionId.startsWith(`q-${tag}-`)), 'the roster includes the fixture question');
  const [first] = runner.questions;
  assert.deepEqual(first.options.map((o) => o.key), ['A', 'B', 'C', 'D', 'E']);
  assert.equal(first.selected, null);
  assert.equal(typeof runner.durationMs, 'number', 'the clock is part of the payload');
});

test('submit with a partial answer body scores the blanks instead of failing PF-01', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `d2b${Date.now()}`;
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessions = [];
  t.after(async () => {
    await cleanupFixture(migrator, prisma, tag, { sessionIds: sessions, configIds: [`cfg-${tag}`, `cfg-${tag}-pin`] });
    await migrator.end();
    await db.close();
  });
  const created = await fixture(prisma, { tag });
  const { session } = await createSession(prisma, created, 'tryout', new Date().toISOString());
  sessions.push(session.id);
  const served = rosterQ(await loadRunner(prisma, session.id, Date.now()));
  await saveAnswer(prisma, session.id, { questionId: served, selected: 'B', flagged: false, elapsedActiveMs: 100 }, Date.now(), new Date().toISOString());

  // The screen sends the answers it holds (one here); the other two produce no answer row at all.
  const result = await submitSession(prisma, session.id, [{ questionId: served, selected: 'B' }], Date.now() + 500, new Date(Date.now() + 500).toISOString());
  assert.ok(result.total.earned >= 0, 'the answered question is scored, not refused');
  assert.equal(result.byQuestion.length, 3, 'every roster question has a result row');
  assert.equal(result.byQuestion.filter((row) => row.selected === null).length, 2, 'blanks stay blank and never earn credit');
  assert.equal(result.total.answeredCount, 1);
});
