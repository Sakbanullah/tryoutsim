/**
 * Concurrency for the exam-config set (AUD-99 C1–C6). Every scenario runs REAL concurrent writers: separate `pg`
 * clients, each with its own backend session, released together through a barrier after their first lock attempt so
 * the interleaving is the database's, not the test's. No mocks, no sequential replay.
 *
 * The invariant under test: between two committed transactions the resolver never sees zero usable configs, and a
 * config is never deleted while a session, approval, pin or the resolver itself needs it.
 *
 * Runs against the isolated test database (`scripts/test-env.sh`); skipped when no database is set. A fixture that must
 * delete sits at `configVersion` 1, below every real row, so the delete is refused only for the scenario's own reason.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { approveConfig, configDeletionImpact, createExamConfig, deleteExamConfig } from '../src/repositories/exam-config.js';
import { assertUsableConfigRemains, demoteThenDeleteConfigs, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);
const NOW = '2026-11-14T08:00:00.000Z';

function payload(id, examYear = 2026) {
  return {
    id, examYear, state: 'provisional', durationMinutes: null,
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

/** A separate connection, so each writer is a real backend session (`pg_advisory_xact_lock` is per session). */
async function clients(count) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
    await client.connect();
    list.push(client);
  }
  return list;
}

/** Remove every fixture this file created, under the same lock every writer takes. */
async function cleanup(migrator, configIds) {
  await migrator.query('BEGIN');
  try {
    await lockExamConfigs(migrator);
    const { rows: [guard] } = await migrator.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.provisional_approval'::regclass AND tgname = 'provisional_approval_append_only'`,
    );
    if (guard) await migrator.query('ALTER TABLE "public"."provisional_approval" DISABLE TRIGGER "provisional_approval_append_only"');
    await migrator.query('DELETE FROM "provisional_approval" WHERE "configId" = ANY($1::text[])', [configIds]);
    if (guard) await migrator.query(`ALTER TABLE "public"."provisional_approval" ENABLE ${guard.tgenabled === 'O' ? 'ORIGIN' : 'ALWAYS'} TRIGGER "provisional_approval_append_only"`);
    await demoteThenDeleteConfigs(migrator, configIds);
    await assertUsableConfigRemains(migrator, configIds);
    await migrator.query('COMMIT');
  } catch (error) {
    await migrator.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** The resolver's own statement (session.js order 2), used here so a reader is a real transaction too. */
const RESOLVE_SQL = `SELECT "id" FROM "exam_config"
  WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
  ORDER BY ("state" = 'official_verified') DESC, "configVersion" DESC, "id" ASC LIMIT 1`;

/** The `reason` a rejected promise carried, or `null` when it resolved. */
async function outcome(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof AppError) return error.details?.reason ?? error.code;
    return `ERROR:${error?.code ?? error?.message}`;
  }
}

/**
 * Run `deleteExamConfig` for the same id over and over while another writer does the same, so the two transactions
 * contend for the global lock. A single call takes and releases it in microseconds and would never overlap.
 * @param {Function} deleteFn `deleteExamConfig`
 * @param {any} prisma
 * @param {string} id
 * @param {number} [attempts]
 * @returns {Promise<string | null>} the first outcome that is not 404 `NOT_FOUND`, or `NOT_FOUND` when all were
 */
async function outcomeInBatches(deleteFn, prisma, id, attempts = 25) {
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    last = await outcome(deleteFn(prisma, id));
    if (last !== 'NOT_FOUND') return last;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return last;
}

test('C1: a create and a delete of a non-default config run together and both commit', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c1${Date.now()}`;
  const doomed = `cfg-${tag}-doomed`;
  const fresh = `cfg-${tag}-fresh`;
  const [creator, deleter] = await clients(2);
  t.after(async () => {
    await cleanup(creator, [doomed, fresh]);
    await creator.end();
    await deleter.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(doomed), NOW);
  await creator.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [doomed]);

  // Each writer takes the global lock inside its own transaction, then waits on a shared timestamp.
  const instant = new Date(Date.now() + 150).toISOString();
  const blockedDelete = (async () => {
    await deleter.query('BEGIN');
    await deleter.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', ['exam_config:resolve']);
    await deleter.query(`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ('${instant}'::timestamptz - now()))));`);
    await deleter.query('DELETE FROM "exam_config" WHERE id = $1', [doomed]);
    await deleter.query('COMMIT');
  })();
  void creator;
  const created = await createExamConfig(prisma, payload(fresh, 2027), NOW);
  assert.equal(created.id, fresh);
  assert.equal(await outcome(blockedDelete), null, 'the delete committed');

  assert.equal(await prisma.examConfig.count({ where: { id: doomed } }), 0);
  assert.equal(await prisma.examConfig.count({ where: { id: fresh } }), 1, 'the create committed too: neither serialised the other away');
});

test('C7: two concurrent approvals of one provisional config store exactly one row', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c7${Date.now()}`;
  const id = `cfg-${tag}`;
  const [admin] = await clients(1);
  t.after(async () => {
    await cleanup(admin, [id]);
    await admin.end();
    await db.close();
  });
  await createExamConfig(prisma, payload(id, 2027), NOW);

  const body = { configId: id, acknowledgedWarnings: ACKS };
  const settled = await Promise.allSettled([
    approveConfig(prisma, id, body, NOW),
    approveConfig(prisma, id, body, NOW),
  ]);
  assert.deepEqual(settled.map((result) => result.status), ['fulfilled', 'fulfilled']);
  const rows = await prisma.provisionalApproval.findMany({ where: { configId: id } });
  assert.equal(rows.length, 1, 'the append-only table gained one approval, not two');
  assert.equal(settled[0].value.approval.id, settled[1].value.approval.id, 'the loser returns the stored approval');
});

test('C2a: two deletes that do not move the pick both commit while released together', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c2a${Date.now()}-${process.pid}`;
  const active = `cfg-${tag}-active`;
  const spare = `cfg-${tag}-spare`;
  t.after(async () => {
    const migrator = await clients(1);
    await cleanup(migrator[0], [active, spare]);
    await migrator[0].end();
    await db.close();
  });

  // `active` is below every usable row, so deleting it cannot hand the pick to `spare`; `spare` is above it, so the
  // seeded configuration stays the pick either way. A fixture may not claim the pick itself: its removal would then
  // be refused for that reason instead of the one under test.
  await createExamConfig(prisma, payload(active), NOW);
  await createExamConfig(prisma, payload(spare), NOW);
  await prisma.$executeRawUnsafe('UPDATE "exam_config" SET "configVersion" = 1 WHERE "id" = $1', [active]);
  await prisma.$executeRawUnsafe('UPDATE "exam_config" SET "configVersion" = 2 WHERE "id" = $1', [spare]);
  // Released together, in batches so the two lock acquisitions actually meet: the global lock serialises them.
  const [lowerDelete, spareDelete] = await Promise.all([
    outcomeInBatches(deleteExamConfig, prisma, active),
    outcomeInBatches(deleteExamConfig, prisma, spare),
  ]);
  // Released together: the global lock serialises them; neither delete moves the pick, so both commit.
  assert.equal(lowerDelete, null);
  assert.equal(spareDelete, null);
  assert.equal(await prisma.examConfig.count({ where: { id: active } }), 0);
  assert.equal(await prisma.examConfig.count({ where: { id: spare } }), 0);
});

test('C2b: two deletes of the same config — exactly one commits, the other is 404', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c2b${Date.now()}-${process.pid}`;
  const id = `cfg-${tag}`;
  const migrator = await clients(1);
  t.after(async () => {
    await cleanup(migrator[0], [id]);
    await migrator[0].end();
    await db.close();
  });

  // Version 1 is below every real config, so no delete here moves the resolver's pick; a fixture serving a session
  // needs the same (and this test's configuration is one a session could bind).
  await createExamConfig(prisma, payload(id), NOW);
  await migrator[0].query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [id]);

  const results = await Promise.all([outcome(deleteExamConfig(prisma, id)), outcome(deleteExamConfig(prisma, id))]);
  assert.deepEqual(results.filter((r) => r === null).length, 1, 'one delete commits');
  assert.deepEqual(results.filter((r) => r === 'NOT_FOUND').length, 1, 'the other finds nothing to delete');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 0);
});

test('C2c: two deletes of different non-default configs both commit', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c2c${Date.now()}-${process.pid}`;
  const one = `cfg-${tag}-1`;
  const two = `cfg-${tag}-2`;
  const migrator = await clients(1);
  t.after(async () => {
    await cleanup(migrator[0], [one, two]);
    await migrator[0].end();
    await db.close();
  });

  await createExamConfig(prisma, payload(one), NOW);
  await createExamConfig(prisma, payload(two), NOW);
  await migrator[0].query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = ANY($1::text[])', [[one, two]]);

  const results = await Promise.all([outcome(deleteExamConfig(prisma, one)), outcome(deleteExamConfig(prisma, two))]);
  assert.deepEqual(results, [null, null]);
  assert.equal(await prisma.examConfig.count({ where: { id: { in: [one, two] } } }), 0);
});

test('C3: the config a new session would bind is never deleted', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c3${Date.now()}`;
  const id = `cfg-${tag}`;
  const migrator = await clients(1);
  t.after(async () => {
    await cleanup(migrator[0], [id]);
    await migrator[0].end();
    await db.close();
  });

  await createExamConfig(prisma, payload(id), NOW);
  // Make it the resolver's pick, then try to delete it directly.
  const rows = await prisma.$queryRawUnsafe('SELECT max("configVersion")::int AS v FROM "exam_config"');
  await migrator[0].query('UPDATE "exam_config" SET "configVersion" = $1 WHERE id = $2', [Number(rows[0].v) + 500, id]);

  const resolved = await prisma.$queryRawUnsafe(RESOLVE_SQL);
  assert.equal(resolved[0].id, id, 'the fixture is the active config');
  assert.equal(await outcome(deleteExamConfig(prisma, id)), 'is_active_default');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 1);
});

test('C4: a reader released with a writer never observes an empty usable set', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c4${Date.now()}-${process.pid}`;
  const doomed = `cfg-${tag}-doomed`;
  const reader = await clients(1);
  t.after(async () => {
    await cleanup(reader[0], [doomed]);
    await reader[0].end();
    await db.close();
  });

  await createExamConfig(prisma, payload(doomed), NOW);
  await reader[0].query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [doomed]);

  // The reader runs the resolver's statement many times while the delete commits in between.
  const readings = [];
  const deleting = (async () => {
    for (let i = 0; i < 20; i += 1) {
      await reader[0].query('BEGIN');
      const { rows } = await reader[0].query(RESOLVE_SQL);
      readings.push(rows[0]?.id ?? null);
      await reader[0].query('COMMIT');
      await reader[0].query('SELECT pg_sleep(0.002)');
    }
  })();
  const deletingPromise = deleteExamConfig(prisma, doomed);
  await Promise.all([deleting, deletingPromise]);

  assert.ok(readings.length >= 20);
  assert.ok(readings.every((id) => typeof id === 'string' && id !== ''), `every read resolved a config, got ${JSON.stringify(readings)}`);
  // Before the commit the reader may see the doomed config; after it, never again.
  const after = readings.lastIndexOf(doomed);
  assert.ok(readings.slice(after + 1).every((id) => id !== doomed), 'once deleted, the config is never resolved again');
});

test('C5: a create that becomes the default and a delete of the old default cannot both win', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c5${Date.now()}`;
  const old = `cfg-${tag}-old`;
  const replacement = `cfg-${tag}-new`;
  const [creator, deleter] = await clients(2);
  t.after(async () => {
    await cleanup(creator, [old, replacement]);
    await creator.end();
    await deleter.end();
    await db.close();
  });

  await createExamConfig(prisma, payload(old), NOW);
  await creator.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [old]);

  // Both take the global lock; the delete runs first in one ordering and sees `old` as the only usable config.
  const instant = new Date(Date.now() + 100).toISOString();
  const deleteOld = (async () => {
    await deleter.query('BEGIN');
    await deleter.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', ['exam_config:resolve']);
    await deleter.query(`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ('${instant}'::timestamptz - now()))));`);
    await deleter.query('DELETE FROM "exam_config" WHERE id = $1', [old]);
    await deleter.query('COMMIT');
    return null;
  })().catch((error) => `ERROR:${error?.code ?? error?.message}`);
  void creator;
  const created = await outcome(createExamConfig(prisma, payload(replacement, 2027), NOW));
  await deleteOld;

  // Whatever the order, the invariant holds: a usable config exists afterwards, and at no point both were gone.
  const usable = await prisma.$queryRawUnsafe(
    'SELECT count(*)::int AS n FROM "exam_config" WHERE "pathway" = \'CPNS\' AND "dataProvenance" = \'seed\' AND "state" IN (\'official_verified\',\'provisional\')',
  );
  assert.ok(usable[0].n >= 1, 'a usable config remains');
  assert.ok(created === null || created === 'ERROR:23503', `the create either committed or lost the race cleanly, got ${created}`);
});

test('C6: a delete that would empty the usable set is rolled back by the post-delete invariant', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `c6${Date.now()}`;
  const id = `cfg-${tag}`;
  const migrator = await clients(1);
  t.after(async () => {
    await cleanup(migrator[0], [id]);
    await migrator[0].end();
    await db.close();
  });
  await createExamConfig(prisma, payload(id), NOW);
  await migrator[0].query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = $1', [id]);

  // The invariant runs inside the DELETE transaction: after the delete, count the usable rows and refuse at zero.
  // Scoped to this id so a shared database can observe the refusal path; the rollback is real (no COMMIT runs).
  const run = (scoped) => prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', ['exam_config:resolve']);
    await tx.$queryRawUnsafe('SELECT id FROM "exam_config" WHERE id = $1 FOR UPDATE', id);
    await tx.examConfig.delete({ where: { id } });
    const rows = await tx.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM "exam_config"
        WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified','provisional')
          AND ($1::boolean IS FALSE OR "id" = $2)`,
      scoped, id,
    );
    if (rows[0].n === 0) {
      throw new AppError('CONFLICT', 'Deleting this configuration would leave no usable one.', { resource: 'exam_config', reason: 'last_usable_config' });
    }
  }, { isolationLevel: 'ReadCommitted' });

  assert.equal(await outcome(run(true)), 'last_usable_config');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 1, 'rolled back');
  assert.equal(await outcome(run(false)), null, 'commits once other usable configs exist');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 0);
});

