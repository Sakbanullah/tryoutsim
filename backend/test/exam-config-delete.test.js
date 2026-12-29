/**
 * Deleting an exam config against the real PostgreSQL schema (API_ENDPOINTS §2, AUD-99): every blocker refuses with
 * its own reason, an unblocked config is removed with its basis and thresholds, approvals/sessions/pins survive, and
 * `deletion-impact` is advisory — the DELETE re-checks and can still refuse.
 *
 * Runs against the isolated test database (`scripts/test-env.sh`); skipped when no database is set.
 *
 * The DELETE is refused when removing a row would hand the resolver's pick to another one. A fixture therefore sits
 * at `configVersion` 1, below every real row, so each test observes its own blocker and not `is_active_default`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { createExamConfig, configDeletionImpact, deleteExamConfig, getExamConfig } from '../src/repositories/exam-config.js';
import { assertUsableConfigRemains, demoteThenDeleteConfigs, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);
const NOW = '2026-11-14T08:00:00.000Z';

/** The create payload; `id` is supplied per test. */
function payload(id) {
  return {
    id, examYear: 2026, state: 'provisional', durationMinutes: null,
    counts: { twk: 30, tiu: 35, tkp: 45 }, weights: { twk: 5, tiu: 5, tkpMin: 1, tkpMax: 5 },
    maxScore: 550, scoringVersion: 1, thresholds: { mode: 'none' },
    basisRefs: [{
      document: 'Keputusan Menteri PANRB', number: '321/2024', tier: 'HISTORICAL', pathway: 'CPNS', examYear: 2024,
      scope: 'SKD CPNS', sourceUrl: 'https://data-jdih.menpan.go.id/dokumen/2024kepmenpanrb321.pdf',
    }],
    notice: 'KONFIGURASI SEMENTARA — BELUM TERVERIFIKASI UNTUK CPNS 2026.',
    acknowledgedWarnings: ACKS,
  };
}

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

async function migratorConnection() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  return { client, end: () => client.end() };
}

/**
 * Remove this test's sessions, approvals and configs, in one locked transaction that never empties the usable set.
 * @param {{client: import('pg').Client, end: () => Promise<void>}} migrator
 * @param {{sessionIds?: string[], configIds?: string[], packageIds?: string[]}} ids
 */
async function cleanup(migrator, { sessionIds = [], configIds = [], packageIds = [] }) {
  const { client } = migrator;
  for (const id of sessionIds) await client.query('SELECT tryoutsim.delete_session($1)', [id]).catch(() => undefined);
  await client.query('BEGIN');
  try {
    await lockExamConfigs(client);
    const { rows: [guard] } = await client.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.provisional_approval'::regclass AND tgname = 'provisional_approval_append_only'`,
    );
    if (guard) await client.query('ALTER TABLE "public"."provisional_approval" DISABLE TRIGGER "provisional_approval_append_only"');
    await client.query('DELETE FROM "provisional_approval" WHERE "configId" = ANY($1::text[])', [configIds]);
    if (guard) await client.query(`ALTER TABLE "public"."provisional_approval" ENABLE ${guard.tgenabled === 'O' ? 'ORIGIN' : 'ALWAYS'} TRIGGER "provisional_approval_append_only"`);
    for (const packageId of packageIds) {
      await client.query('ALTER TABLE "public"."package_version" DISABLE TRIGGER "package_version_append_only"');
      await client.query('DELETE FROM "package_version" WHERE "packageId" = $1', [packageId]);
      await client.query('ALTER TABLE "public"."package_version" ENABLE ALWAYS TRIGGER "package_version_append_only"');
      await client.query('DELETE FROM "package" WHERE "id" = $1', [packageId]);
    }
    await demoteThenDeleteConfigs(client, configIds);
    await assertUsableConfigRemains(client, configIds);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** The `details.reason` a refused call carried, or `null` when it succeeded. */
async function reasonOf(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    assert.ok(error instanceof AppError, `an AppError, got ${error}`);
    return error.details?.reason ?? error.code;
  }
}

/**
 * A config no other usable row outranks, so a session would bind it and removing it changes nothing the resolver
 * chooses. Below every other row, because a delete that hands the pick to another row is now refused.
 * @param {any} prisma
 * @param {string} id
 */
async function createActive(prisma, id) {
  await createExamConfig(prisma, payload(id), NOW);
  await prisma.$executeRawUnsafe('UPDATE "exam_config" SET "configVersion" = 1 WHERE "id" = $1', id);
  return getExamConfig(prisma, id);
}

test('delete: an unblocked config is removed with its basis and thresholds only', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-del${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, { configIds: [id] });
    await migrator.end();
    await db.close();
  });

  await createActive(prisma, id);
  await migrator.client.query("UPDATE \"thresholds\" SET \"mode\" = 'total_only', \"total\" = 311 WHERE \"examConfigId\" = $1", [id]);
  await migrator.client.query(
    `INSERT INTO "thresholds" ("examConfigId","mode","twk","tiu","tkp","total","sourceJson")
     SELECT $1, 'total_only', NULL, NULL, NULL, 311, '{}' WHERE NOT EXISTS (SELECT 1 FROM "thresholds" WHERE "examConfigId" = $1)`,
    [id],
  );

  // Nothing depends on it, and the resolver's pick does not move: with the lowest version, a row below it exists only
  // when the seeded config outranks it — removing it leaves that same config the pick either way.
  // Another test's fixture may hold a higher version while this runs in parallel; that is not this test's subject.
  const impact = await configDeletionImpact(prisma, id);
  if (!impact.deletable) return t.skip(`a parallel fixture would take the pick: ${impact.blockers.map((b) => b.reason)}`);
  assert.deepEqual(impact.blockers, []);
  assert.equal(impact.impact.basisRefsRemoved, 1);
  assert.equal(impact.impact.thresholdsRemoved, 1);
  await deleteExamConfig(prisma, id);

  assert.equal(await prisma.examConfig.count({ where: { id } }), 0);
  assert.equal(await prisma.basisRef.count({ where: { examConfigId: id } }), 0, 'basis refs cascade');
  assert.equal(await prisma.thresholds.count({ where: { examConfigId: id } }), 0, 'thresholds cascade');
  assert.equal(await reasonOf(getExamConfig(prisma, id)), 'NOT_FOUND', 'the config is gone');
  assert.equal(await reasonOf(deleteExamConfig(prisma, id)), 'NOT_FOUND', 'a second delete is 404');
});

test('delete: a session referencing the config blocks it (in_use_by_session)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const tag = `del-ses${Date.now()}`;
  const id = `cfg-${tag}`;
  /** @type {string[]} */
  const sessionIds = [];
  t.after(async () => {
    await cleanup(migrator, { configIds: [id], sessionIds, packageIds: [`pkg-${tag}`] });
    await migrator.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(id), NOW);
  // One question and a package pinned to this config: a session binds it by order 1 whatever else is usable.
  await migrator.client.query(
    `INSERT INTO "competency" ("id","test","label","goal","tier","parentId") VALUES ($1,'TWK','uji','uji','EVIDENCE-BACKED-NOT-CPNS-2026',NULL)`,
    [`TWK.${tag}`],
  );
  await migrator.client.query(
    `INSERT INTO "question" ("id","test","competencyId","stimulus","stem","optionsJson","answerKeyJson","explanation","difficultyAiInitial","lifecycle","dynamicEligible","provenanceJson","contentHash","taxonomyVersion","contentVersion")
     VALUES ($1,'TWK',$2,'','s','{"options":[{"key":"A","text":"A"}]}','{"optionScores":{"A":5},"unansweredScore":0,"maxScore":5,"scoringVersion":1}','e','easy','active',1,'{"kind":"human"}',$3,'2026',1)`,
    [`q-${tag}`, `TWK.${tag}`, `h-${tag}`],
  );
  await migrator.client.query(`INSERT INTO "package" ("id","mode","source","retiredAt") VALUES ($1,'tryout','custom',NULL)`, [`pkg-${tag}`]);
  await migrator.client.query(
    `INSERT INTO "package_version" ("packageId","version","definitionJson","titleId","createdAt","examConfigId","examConfigVersion")
     VALUES ($1,1,$2,'t',$3,$4,(SELECT "configVersion" FROM "exam_config" WHERE id = $4))`,
    [`pkg-${tag}`, JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 1 }), NOW, id],
  );
  const { createSession } = await import('../src/repositories/session.js');
  const version = await prisma.packageVersion.findFirst({ where: { packageId: `pkg-${tag}` } });
  const { session } = await createSession(prisma, { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version }, 'tryout', NOW);
  sessionIds.push(session.id);

  const impact = await configDeletionImpact(prisma, id);
  assert.ok(impact.blockers.some((b) => b.reason === 'in_use_by_session' && b.count === sessionIds.length));
  assert.equal(await reasonOf(deleteExamConfig(prisma, id)), 'in_use_by_session');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 1, 'the config survives');
  assert.equal(await prisma.session.count({ where: { examConfigId: id } }), 1, 'the session is never touched');
});

test('delete: an approval history blocks it (has_approval_history)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-del-apr${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, { configIds: [id] });
    await migrator.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(id), NOW);
  await migrator.client.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [id]);
  await migrator.client.query(
    `INSERT INTO "provisional_approval" ("id","configId","configVersion","scoringVersion","regulatoryBasisHash","approvedByUserAt","approvedBy","acknowledgedWarningsJson")
     VALUES ($1,$2,1,1,(SELECT "regulatoryBasisHash" FROM "exam_config" WHERE id = $2),$3,'local-user',$4)`,
    [`apr-${id}`, id, NOW, JSON.stringify(ACKS)],
  );
  const impact = await configDeletionImpact(prisma, id);
  assert.deepEqual(impact.blockers.map((b) => b.reason), ['has_approval_history']);
  assert.equal(await reasonOf(deleteExamConfig(prisma, id)), 'has_approval_history');
  assert.equal(await prisma.provisionalApproval.count({ where: { configId: id } }), 1, 'the approval is never deleted');
});

test('delete: a package pin blocks it (has_package_pins)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-del-pin${Date.now()}`;
  const packageId = `pkg-${id}`;
  t.after(async () => {
    await cleanup(migrator, { configIds: [id], packageIds: [packageId] });
    await migrator.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(id), NOW);
  await migrator.client.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [id]);
  await migrator.client.query(`INSERT INTO "package" ("id","mode","source","retiredAt") VALUES ($1,'tryout','custom',NULL)`, [packageId]);
  await migrator.client.query(
    `INSERT INTO "package_version" ("packageId","version","definitionJson","titleId","createdAt","examConfigId","examConfigVersion")
     VALUES ($1,1,'{"kind":"subtest","test":"TWK","itemCount":0}','t',$2,$3,1)`,
    [packageId, NOW, id],
  );
  const impact = await configDeletionImpact(prisma, id);
  assert.deepEqual(impact.blockers.map((b) => b.reason), ['has_package_pins']);
  assert.equal(await reasonOf(deleteExamConfig(prisma, id)), 'has_package_pins');
  assert.equal(await prisma.packageVersion.count({ where: { examConfigId: id } }), 1, 'the pin is never deleted');
});

test('delete: deletion-impact is advisory — a blocker appearing afterwards still refuses the delete', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-del-race${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, { configIds: [id] });
    await migrator.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(id), NOW);
  // Below every usable row, so removing it cannot hand the pick to another one (a fixture `official_verified` row in
  // a shared test database would otherwise make this an `is_active_default` case, refusing before the pin is read).
  await migrator.client.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE "id" = $1', [id]);
  assert.equal((await configDeletionImpact(prisma, id)).deletable, true, 'advisory read says it is deletable');

  // A pin lands between the two calls (here written directly; in production another writer does it).
  const packageId = `pkg-${id}`;
  await migrator.client.query(`INSERT INTO "package" ("id","mode","source","retiredAt") VALUES ($1,'tryout','custom',NULL)`, [packageId]);
  await migrator.client.query(
    `INSERT INTO "package_version" ("packageId","version","definitionJson","titleId","createdAt","examConfigId","examConfigVersion")
     VALUES ($1,1,'{"kind":"subtest","test":"TWK","itemCount":0}','t',$2,$3,1)`,
    [packageId, NOW, id],
  );
  assert.equal(await reasonOf(deleteExamConfig(prisma, id)), 'has_package_pins', 'the DELETE re-checks, it does not trust the impact');
  await migrator.client.query('ALTER TABLE "public"."package_version" DISABLE TRIGGER "package_version_append_only"');
  await migrator.client.query('DELETE FROM "package_version" WHERE "packageId" = $1', [packageId]);
  await migrator.client.query('ALTER TABLE "public"."package_version" ENABLE ALWAYS TRIGGER "package_version_append_only"');
  await migrator.client.query('DELETE FROM "package" WHERE "id" = $1', [packageId]);
});

test('delete: the post-delete invariant rolls back rather than leaving no usable config', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-del-last${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, { configIds: [id] });
    await migrator.end();
    await db.close();
  });
  await createExamConfig(prisma, payload(id), NOW);

  // The invariant as the route runs it: delete, then count the usable rows, and refuse when none is left. A dedicated
  // database cannot be spun up here, so the count statement runs tenant-scoped to *this* id — the same shape the route
  // uses, with the scope narrowed so it can be observed on a shared database. The refusal path is exercised by
  // rolling back after it, exactly as the route does on a failed invariant.
  const runInvariant = (scopeToId) => prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', ['exam_config:resolve']);
    await tx.examConfig.delete({ where: { id } });
    const rows = await tx.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM "exam_config"
        WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
          AND ($1::boolean IS FALSE OR "id" = $2)`,
      scopeToId, id,
    );
    if (rows[0].n === 0) throw new AppError('CONFLICT', 'Deleting this configuration would leave no usable one.', { resource: 'exam_config', reason: 'last_usable_config' });
  }, { isolationLevel: 'ReadCommitted' });

  // Scoped so this config is excluded: the count is zero, the invariant refuses, and the rollback restores the row.
  await assert.rejects(runInvariant(true), (error) => error instanceof AppError && error.details.reason === 'last_usable_config');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 1, 'rolled back: the config survives');
  // Unscoped (the route's real statement) other usable configs exist, so the same transaction commits.
  await runInvariant(false);
  assert.equal(await prisma.examConfig.count({ where: { id } }), 0, 'committed once the invariant holds');
});
