/**
 * `POST /exam-configs` against the real PostgreSQL schema (API_ENDPOINTS §2, PRD FR-E5): the documented provisional
 * payload, the server-owned fields, the next-version rule, the ordered basis hash and the threshold mode.
 *
 * Runs against the isolated test database (`scripts/test-env.sh`); skipped when no database is set. Every fixture is
 * created by this test and removed here.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { createExamConfig, getExamConfig } from '../src/repositories/exam-config.js';
import { nextConfigVersion } from '../src/domain/exam-config-create.js';
import { assertUsableConfigRemains, demoteThenDeleteConfigs, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);
const NOW = '2026-11-14T08:00:00.000Z';

/** The payload the Product Owner approved, verbatim. */
const PAYLOAD = Object.freeze({
  id: 'skd-cpns-2026-provisional',
  examYear: 2026,
  state: 'provisional',
  durationMinutes: null,
  counts: { twk: 30, tiu: 35, tkp: 45 },
  weights: { twk: 5, tiu: 5, tkpMin: 1, tkpMax: 5 },
  maxScore: 550,
  scoringVersion: 1,
  thresholds: { mode: 'none' },
  basisRefs: [
    {
      document: 'Peraturan Menteri PANRB', number: '6/2024', tier: 'VERIFIED-CURRENT', pathway: 'CPNS', examYear: 2026,
      scope: 'Pasal 30 — seleksi kompetensi dasar CPNS',
      sourceUrl: 'https://peraturan.bpk.go.id/Details/294203/permen-panrb-no-6-tahun-2024',
    },
    {
      document: 'Keputusan Menteri PANRB', number: '321/2024', tier: 'HISTORICAL', pathway: 'CPNS', examYear: 2024,
      scope: 'SKD CPNS — counts, weights, maximum',
      sourceUrl: 'https://data-jdih.menpan.go.id/dokumen/2024kepmenpanrb321.pdf',
    },
  ],
  notice: 'KONFIGURASI SEMENTARA — BELUM TERVERIFIKASI UNTUK CPNS 2026. Jumlah dan bobot soal mengacu pada Kepmen PANRB 321/2024 (historis). Ambang batas dan durasi ujian belum ditetapkan.',
  acknowledgedWarnings: ACKS,
});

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

/** A migrator connection: the append-only guards and the approval rows are the owner's to change. */
async function migratorConnection() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  return { client, end: () => client.end() };
}

/**
 * Remove this fixture's configs, approvals and dependent rows in one locked transaction, then the configs.
 * @param {{client: import('pg').Client, end: () => Promise<void>}} migrator
 * @param {string[]} configIds
 */
async function cleanup(migrator, configIds) {
  if (configIds.length === 0) return;
  const { client } = migrator;
  await client.query('BEGIN');
  try {
    await lockExamConfigs(client);
    const { rows: [guard] } = await client.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.provisional_approval'::regclass AND tgname = 'provisional_approval_append_only'`,
    );
    if (guard) await client.query('ALTER TABLE "public"."provisional_approval" DISABLE TRIGGER "provisional_approval_append_only"');
    await client.query('DELETE FROM "provisional_approval" WHERE "configId" = ANY($1::text[])', [configIds]);
    if (guard) await client.query(`ALTER TABLE "public"."provisional_approval" ENABLE ${guard.tgenabled === 'O' ? 'ORIGIN' : 'ALWAYS'} TRIGGER "provisional_approval_append_only"`);
    await demoteThenDeleteConfigs(client, configIds);
    await assertUsableConfigRemains(client, configIds);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/** The first field failure the call raised, or `null` when it succeeded. */
async function failureOf(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'VALIDATION_FAILED') throw error;
    return error.details.fields[0];
  }
}

test('create: the documented payload is stored provisional, with every server-owned field derived', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-create${Date.now()}`;
  /** Ids this test creates, removed together in `t.after`. */
  const cleanupIds = [id];
  t.after(async () => {
    await cleanup(migrator, cleanupIds);
    await migrator.end();
    await db.close();
  });

  const created = await createExamConfig(prisma, { ...PAYLOAD, id }, NOW);
  assert.equal(created.id, id);
  assert.equal(created.state, 'provisional');
  assert.equal(created.pathway, 'CPNS', 'the pathway is the server\'s, never the request\'s');
  assert.equal(created.dataProvenance, 'seed');
  assert.equal(created.configVersion, 1, 'the first version of a new id is 1');
  assert.equal(created.structure.itemCount, 110, 'itemCount is the sum of the counts');
  assert.deepEqual(created.structure.counts, { TWK: 30, TIU: 35, TKP: 45 });
  assert.equal(created.structure.maxScore, 550);
  assert.equal(created.structure.durationMinutes, null, 'no duration is invented');
  assert.deepEqual(created.thresholds, { mode: 'none' }, 'mode none stores no threshold row');
  assert.equal(created.thresholdVerdictPossible, false, 'a config without thresholds yields no verdict');
  assert.equal(created.approval, null);
  assert.deepEqual(created.acknowledgements.map((w) => w.id), ACKS, 'the management UI renders this list');
  assert.equal(created.regulatoryBasis.length, 2);
  assert.deepEqual(created.regulatoryBasis.map((b) => b.number).sort(), ['321/2024', '6/2024']);
  // The hash is over the request order, never the row order: reversing the refs changes it.
  const reversed = await createExamConfig(prisma, {
    ...PAYLOAD, id: `${id}-reversed`, basisRefs: [...PAYLOAD.basisRefs].reverse(),
  }, NOW);
  cleanupIds.push(`${id}-reversed`);
  assert.notEqual(reversed.regulatoryBasisHash, created.regulatoryBasisHash, 'the ordered basis binds the hash');

  // Ordered hash: sha256 over the refs in request order, so re-ordering the same evidence is a different basis.
  // Built from the payload itself, so the test cannot drift from the documented strings.
  const { createHash } = await import('node:crypto');
  const expected = createHash('sha256').update(
    PAYLOAD.basisRefs.map((r) => [r.document, r.number, r.tier, r.examYear, 'CPNS', r.scope, r.sourceUrl].join('|')).join('\n'),
  ).digest('hex');
  assert.equal(created.regulatoryBasisHash, expected, 'regulatoryBasisHash is sha256 over the ordered basis refs');

  const read = await getExamConfig(prisma, id);
  assert.deepEqual(read, created, 'a fresh read returns the same contract object');
});

test('create: a re-created id is pushed above the version its approval history claims', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-version${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, [id]);
    await migrator.end();
    await db.close();
  });

  // `exam_config` is keyed by id alone, so a re-created id is the only way a fresh version meets an old approval's
  // version. Pinning that rule needs the approval history to outlive its config, which RESTRICT forbids on this
  // schema — so the rule is exercised through the same pure function the repository calls.
  assert.equal(nextConfigVersion(null, 7), 8, 'the version above the highest any approval claims for this id');
  assert.equal(nextConfigVersion(null, null), 1, 'a fresh id starts at 1');

  // And the route still refuses a taken id outright (that is how the schema prevents the state at all).
  await createExamConfig(prisma, { ...PAYLOAD, id }, NOW);
  assert.equal((await failureOf(createExamConfig(prisma, { ...PAYLOAD, id }, NOW)))?.rule, 'id_exists');
});

test('create: an id that already has a row is 400 id_exists and changes nothing', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-taken${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, [id]);
    await migrator.end();
    await db.close();
  });
  const first = await createExamConfig(prisma, { ...PAYLOAD, id }, NOW);
  assert.equal(first.configVersion, 1);

  const failure = await failureOf(createExamConfig(prisma, { ...PAYLOAD, id, examYear: 2027 }, NOW));
  assert.equal(failure?.rule, 'id_exists');
  const { rows } = await migrator.client.query('SELECT "examYear", "configVersion", "regulatoryBasisHash" FROM "exam_config" WHERE id = $1', [id]);
  assert.deepEqual(rows, [{ examYear: 2026, configVersion: 1, regulatoryBasisHash: first.regulatoryBasisHash }]);
});

test('create: every malformed request is VALIDATION_FAILED and writes nothing', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const id = `cfg-invalid${Date.now()}`;

  const cases = [
    ['unknown field', { ...PAYLOAD, id, itemCount: 110 }, 'itemCount', 'unknown_field'],
    ['server-owned pathway', { ...PAYLOAD, id, pathway: 'CPNS' }, 'pathway', 'unknown_field'],
    ['no basis', { ...PAYLOAD, id, basisRefs: [] }, 'basisRefs', 'min_items'],
    ['basis without source', { ...PAYLOAD, id, basisRefs: [{ ...PAYLOAD.basisRefs[0], sourceUrl: '' }] }, 'basisRefs[0].sourceUrl', 'required'],
    ['unknown tier', { ...PAYLOAD, id, basisRefs: [{ ...PAYLOAD.basisRefs[0], tier: 'TRUST-ME' }] }, 'basisRefs[0].tier', 'required'],
    ['bad threshold mode', { ...PAYLOAD, id, thresholds: { mode: 'some' } }, 'thresholds.mode', 'enum'],
    ['threshold value in mode none', { ...PAYLOAD, id, thresholds: { mode: 'none', total: 10 } }, 'thresholds.total', 'unknown_field'],
    ['tkpMin above tkpMax', { ...PAYLOAD, id, weights: { ...PAYLOAD.weights, tkpMin: 5, tkpMax: 1 } }, 'weights', 'int_range'],
    ['state not provisional', { ...PAYLOAD, id, state: 'official_verified' }, 'state', 'enum'],
    ['non-integer year', { ...PAYLOAD, id, examYear: '2026' }, 'examYear', 'int_range'],
  ];
  for (const [name, body, path, rule] of cases) {
    const failure = await failureOf(createExamConfig(prisma, body, NOW));
    assert.ok(failure, `${name}: refused`);
    assert.equal(failure.path, path, name);
    assert.equal(failure.rule, rule, name);
  }
  assert.equal(await prisma.examConfig.count({ where: { id } }), 0, 'no refused request stored a row');
});

test('create: a thresholded config stores exactly the mode\'s values and its evidence source', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const migrator = await migratorConnection();
  const id = `cfg-threshold${Date.now()}`;
  t.after(async () => {
    await cleanup(migrator, [id]);
    await migrator.end();
    await db.close();
  });

  const created = await createExamConfig(prisma, { ...PAYLOAD, id, thresholds: { mode: 'per_subtest_and_total', TWK: 65, TIU: 80, TKP: 166, total: 311 } }, NOW);
  assert.deepEqual(
    { mode: created.thresholds.mode, TWK: created.thresholds.TWK, TIU: created.thresholds.TIU, TKP: created.thresholds.TKP, total: created.thresholds.total },
    { mode: 'per_subtest_and_total', TWK: 65, TIU: 80, TKP: 166, total: 311 },
  );
  assert.equal(created.thresholds.source.tier, 'VERIFIED-CURRENT', 'the threshold cites the first basis ref');
  // A HISTORICAL-CURRENT threshold basis is not an authority, so a verdict still needs an approval (PF-10).
  assert.equal(created.thresholdVerdictPossible, false, 'no approval yet: no verdict');

  const { rows } = await migrator.client.query('SELECT mode, twk, tiu, tkp, total FROM "thresholds" WHERE "examConfigId" = $1', [id]);
  assert.deepEqual(rows, [{ mode: 'per_subtest_and_total', twk: 65, tiu: 80, tkp: 166, total: 311 }]);
});

test('create: a duplicate basis number is refused (the stored ref is keyed by it)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const id = `cfg-dup${Date.now()}`;
  const failure = await failureOf(createExamConfig(prisma, { ...PAYLOAD, id, basisRefs: [PAYLOAD.basisRefs[0], PAYLOAD.basisRefs[0]] }, NOW));
  assert.equal(failure?.rule, 'unique_items');
  assert.equal(await prisma.examConfig.count({ where: { id } }), 0, 'nothing was written');
});
