/**
 * Analytics + recommendations routes over the real PostgreSQL 18 schema (ANALYTICS_ENGINE §2–§6,
 * RECOMMENDATION_ENGINE §4–§5): reportable vs insufficient_data, TKP attainment vs TWK accuracy,
 * the ANA-1 ancestor roll-up, the ≥3-session trend gate, the drill package + session path, and all
 * three `MaterialOffer` states.
 *
 * Every session fixture is scored through the real submit path, so the stored `score_result` rows
 * the analytics read model derives from are the same shape production writes. Skipped when
 * `DATABASE_URL_APP` is absent or unreachable; the skip is reported, never a silent pass.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { approveConfig } from '../src/repositories/exam-config.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { buildAnalyticsSnapshot, buildTrendSeries } from '../src/repositories/analytics.js';
import { materialOffer } from '../src/routes/analytics.js';
import { createSession, submitSession, loadRunner } from '../src/repositories/session.js';
import { assertUsableConfigRemains, deleteGuarded, demoteThenDeleteConfigs, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
/** The fixed acknowledgement set a provisional config requires (AUD-98). */
const ACKS = ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id);
const DRILL_ITEM_COUNT = 10;

/**
 * A unique tag that is also a legal taxonomy segment (COMPETENCY_TAXONOMY §2: uppercase
 * letters/digits only, no separators), so fixture competency ids satisfy the same id format the
 * routes validate.
 * @param {string} prefix
 * @returns {string}
 */
function taxonomyTag(prefix) {
  return `${prefix}${Date.now().toString(36).toUpperCase()}${process.pid.toString(36).toUpperCase()}`;
}

/**
 * A plain `pg` connection as the migrator, for fixture writes the app role is forbidden
 * (append-only tables). Tests only; the runtime never holds this URL.
 * @returns {Promise<{client: import('pg').Client, end: () => Promise<void>}>}
 */
async function migratorConnection() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  return { client, end: () => client.end() };
}

/**
 * A unique participant row so an analytics test reads only its own sessions. The snapshot and the
 * trend both default to the whole database, and the DB suites run concurrently on one schema, so
 * without this filter another suite's submitted session lands in the assertions (03385a56).
 * @param {any} prisma
 * @param {string} tag
 * @returns {Promise<string>} the participant id
 */
async function participantFor(prisma, tag) {
  const id = `pt-${tag}`;
  const now = new Date().toISOString();
  await prisma.participant.create({ data: { id, tokenHash: `th-${tag}`, createdAt: now, lastSeenAt: now } });
  return id;
}

/**
 * Wrap a test's cleanup so the migrator connection and the app pool close even when a step inside
 * throws. A leaked socket keeps the runner's event loop alive after every test reported, which is
 * what turned one failed assertion into an hour-long stall (03385a56).
 * @param {{end: () => Promise<void>}} migrator
 * @param {{close: () => Promise<void>}} db
 * @param {() => Promise<void>} body
 * @returns {() => Promise<void>}
 */
function releaseAfter(migrator, db, body) {
  return async () => {
    try {
      await body();
    } finally {
      await migrator.end().catch(() => {});
      await db.close().catch(() => {});
    }
  };
}

/** Connect as the app role, or `null` with the reason. */
async function database() {
  if (!process.env.DATABASE_URL_APP) return { db: null, reason: 'DATABASE_URL_APP is not set' };
  try {
    const config = loadConfig();
    const db = connect(config);
    await db.prisma.$queryRaw`SELECT 1`;
    return { db, reason: '' };
  } catch (error) {
    return { db: null, reason: `database unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Remove a fixture's rows. Append-only tables (`provisional_approval`, `package_version`) take the
 * migrator connection; sessions go through the schema's own delete function.
 * @param {{client: import('pg').Client}} migrator
 * @param {any} prisma
 * @param {{packageIds: string[], configIds: string[], sessionIds: string[]}} ids
 */
async function cleanup(migrator, prisma, { packageIds, configIds, sessionIds }) {
  for (const id of sessionIds) await prisma.$queryRaw`SELECT tryoutsim.delete_session(${id})`.catch(() => undefined);
  await migrator.client.query('BEGIN');
  try {
    await lockExamConfigs(migrator.client);
    const { rows: [guard] } = await migrator.client.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.provisional_approval'::regclass AND tgname = 'provisional_approval_append_only'`,
    );
    if (guard) await migrator.client.query('ALTER TABLE "public"."provisional_approval" DISABLE TRIGGER "provisional_approval_append_only"');
    await migrator.client.query('DELETE FROM "provisional_approval" WHERE "configId" = ANY($1::text[])', [configIds]);
    if (guard) {
      // `tgenabled` is O (plain), A (always) or R (replica); only the last two take a modifier.
      const mode = guard.tgenabled === 'A' ? 'ALWAYS ' : guard.tgenabled === 'R' ? 'REPLICA ' : '';
      await migrator.client.query(`ALTER TABLE "public"."provisional_approval" ENABLE ${mode}TRIGGER "provisional_approval_append_only"`);
    }
    await demoteThenDeleteConfigs(migrator.client, configIds);
    await assertUsableConfigRemains(migrator.client);
    await migrator.client.query('COMMIT');
  } catch (error) {
    await migrator.client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  for (const packageId of packageIds) {
    await deleteGuarded(migrator.client, 'package_version', 'package_version_append_only', '"packageId" = $1', [packageId]).catch(() => undefined);
    await prisma.package.deleteMany({ where: { id: packageId } }).catch(() => undefined);
  }
}

/**
 * Fixture: one competency (leaf, with an optional parent domain), N TWK questions, one provisional
 * config with a threshold, one tryout package whose roster is exactly those questions. Ids carry
 * `tag` so parallel runs never collide.
 * @param {any} prisma
 * @param {{tag: string, questionCount?: number, parentId?: string | null}} input
 * @returns {Promise<{competencyId: string, configId: string, pkg: object, version: object}>}
 */
async function fixture(prisma, { tag, questionCount = 5, parentId = null }) {
  const configId = `cfg-${tag}`;
  // The id is a legal taxonomy segment (uppercase letters/digits, no separators), so the drill
  // route's format check accepts the fixture's own leaf.
  const competencyId = `TWK.${tag}${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`;
  await prisma.competency.create({
    data: { id: competencyId, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId },
  });
  for (let i = 0; i < questionCount; i += 1) {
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
  await prisma.examConfig.create({
    data: {
      id: configId, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: null,
      itemCount: questionCount, twkCount: questionCount, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5,
      tkpWeightMin: 1, tkpWeightMax: 5, maxScore: questionCount * 5, notice: 'UNV-01 uji', scoringVersion: 1,
      configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.thresholds.create({
    data: { examConfigId: configId, mode: 'total_only', total: 10, sourceJson: JSON.stringify({ tier: 'HISTORICAL', pathway: 'CPNS' }) },
  });
  const pkg = await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const version = await prisma.packageVersion.create({
    data: {
      packageId: `pkg-${tag}`, version: 1, titleId: `paket ${tag}`, createdAt: new Date().toISOString(),
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: questionCount, competencyIds: [competencyId] }),
      examConfigId: configId, examConfigVersion: 1,
    },
  });
  return { competencyId, configId, pkg, version };
}

/**
 * Score one session end to end through the real submit path: answer every roster question with a
 * chosen option, submit, and return the stored result.
 * @param {any} prisma
 * @param {{id: string}} session
 * @param {string} selected the option to answer every roster question with
 * @param {number} startMs fixed base time (ms)
 * @returns {Promise<object>} the stored ScoreResult
 */
async function scoreSessionFixture(prisma, session, selected, startMs) {
  const runner = await loadRunner(prisma, session.id, startMs);
  const answers = runner.questions.map((q) => ({ questionId: q.questionId, selected }));
  return submitSession(prisma, session.id, answers, startMs + 1000, new Date(startMs + 1000).toISOString());
}

test('analytics: reportable cells, zero_correct, TKP-free snapshot fields and the ancestor roll-up', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANA');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds: [`pkg-${tag}`], configIds: [`cfg-${tag}`], sessionIds });
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { startsWith: `pt-${tag}` } } }).catch(() => undefined);
  }));

  // A domain above the fixture's leaf, so the ANA-1 roll-up has an ancestor to emit.
  const parentId = `TWK.P${tag}`;
  await prisma.competency.create({
    data: { id: parentId, test: 'TWK', label: 'domain uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  const participantId = await participantFor(prisma, tag);
  const f = await fixture(prisma, { tag, questionCount: 5, parentId });
  await approveConfig(prisma, f.configId, { configId: f.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
  const { session } = await createSession(prisma, f, 'tryout', new Date().toISOString(), participantId);
  sessionIds.push(session.id);
  const result = await scoreSessionFixture(prisma, session, 'B', Date.parse('2026-11-10T08:00:00.000Z'));

  const snapshot = await buildAnalyticsSnapshot(prisma, participantId);
  // Per test: TWK accuracy from the fixture's stored result (5 answered, all keyed B = correct).
  assert.equal(snapshot.perTest.TWK.metric, 'accuracy');
  assert.deepEqual(
    { percent: snapshot.perTest.TWK.percent, numerator: snapshot.perTest.TWK.numerator, denominator: snapshot.perTest.TWK.denominator, answeredCount: snapshot.perTest.TWK.answeredCount },
    { percent: 100, numerator: result.byTest.TWK.earned, denominator: result.byTest.TWK.possible, answeredCount: 5 },
  );
  assert.equal(snapshot.perTest.TWK.state, 'reportable');
  // No TKP anywhere in this fixture, so the TKP cell is insufficient_data with percent null.
  assert.equal(snapshot.perTest.TKP.state, 'insufficient_data');
  assert.equal(snapshot.perTest.TKP.percent, null);
  // ANA-1: the leaf cell and its ancestor both exist; the ancestor sums the leaf bucket.
  assert.equal(snapshot.perCompetency[f.competencyId].percent, 100);
  assert.equal(snapshot.perCompetency[parentId].percent, 100);
  assert.deepEqual(
    { n: snapshot.perCompetency[parentId].numerator, d: snapshot.perCompetency[parentId].denominator, s: snapshot.perCompetency[parentId].sessionCount },
    { n: snapshot.perCompetency[f.competencyId].numerator, d: snapshot.perCompetency[f.competencyId].denominator, s: snapshot.perCompetency[f.competencyId].sessionCount },
    'the ancestor bucket is the sum of its leaves, same sessions',
  );
  // Difficulty (§4.1, aiInitial): every roster question is `easy` and fully correct.
  assert.equal(snapshot.difficulty.TWK.easy.percent, 100);
  assert.equal(snapshot.difficulty.TWK.medium.state, 'insufficient_data');
  // Response time: the median of the stored elapsed times is an integer ≥ 0.
  assert.equal(snapshot.responseTime.answeredCount, 5);
  assert.ok(Number.isInteger(snapshot.responseTime.medianSeconds));
  // One version in scope → mixed false, one listed triple.
  assert.equal(snapshot.comparability.mixed, false);
  assert.equal(snapshot.comparability.versions.length, 1);
  assert.equal(snapshot.comparability.versions[0].sessionCount, 1);
  // testMean mirrors the reportable perTest percent (§6).
  assert.equal(snapshot.testMean.TWK, snapshot.perTest.TWK.percent);
  assert.equal(snapshot.testMean.TKP, null);
});

test('analytics: one answered TWK question is insufficient_data, three scored sessions still are for the aggregate note', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANB');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds: [`pkg-${tag}`], configIds: [`cfg-${tag}`], sessionIds });
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { startsWith: `pt-${tag}` } } }).catch(() => undefined);
  }));
  const participantId = await participantFor(prisma, tag);
  const f = await fixture(prisma, { tag, questionCount: 1 });
  await approveConfig(prisma, f.configId, { configId: f.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
  const { session } = await createSession(prisma, f, 'tryout', new Date().toISOString(), participantId);
  sessionIds.push(session.id);
  await scoreSessionFixture(prisma, session, 'A', Date.parse('2026-11-10T08:00:00.000Z'));

  const snapshot = await buildAnalyticsSnapshot(prisma, participantId);
  // n=1 < 5: the cell keeps its counts but hides the percent and never ranks (§3.1).
  const cell = snapshot.perCompetency[f.competencyId];
  assert.deepEqual(
    { state: cell.state, percent: cell.percent, answeredCount: cell.answeredCount, numerator: cell.numerator, denominator: cell.denominator },
    { state: 'insufficient_data', percent: null, answeredCount: 1, numerator: 0, denominator: 5 },
  );
  // One scored session, so the aggregate cells say so (§3.3: "butuh ≥3 sesi").
  assert.equal(snapshot.perTest.TWK.sampleNote, 'butuh ≥3 sesi');
});

test('analytics: trend needs three sessions of one triple, and stays insufficient_data below it', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANC');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds: [`pkg-${tag}`], configIds: [`cfg-${tag}`], sessionIds });
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { startsWith: `pt-${tag}` } } }).catch(() => undefined);
  }));
  const participantId = await participantFor(prisma, tag);
  const f = await fixture(prisma, { tag, questionCount: 5 });
  await approveConfig(prisma, f.configId, { configId: f.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
  const base = Date.parse('2026-11-10T08:00:00.000Z');

  // Two sessions: below the ≥3 gate.
  for (let i = 0; i < 2; i += 1) {
    const { session } = await createSession(prisma, f, 'tryout', new Date(base + i * 1000).toISOString(), participantId);
    sessionIds.push(session.id);
    await scoreSessionFixture(prisma, session, i === 0 ? 'B' : 'A', base + i * 1000);
  }
  const short = await buildTrendSeries(prisma, f.competencyId, participantId);
  assert.equal(short.state, 'insufficient_data');
  assert.equal(short.points.length, 2, 'the points are still listed with their counts');
  assert.equal(short.direction, 'stable');

  // Third session: reportable now, direction from the ordered percents (60 → 0 → 0 declines… the
  // exact value is fixed by the fixture: every answer keyed to the same option letter).
  const { session } = await createSession(prisma, f, 'tryout', new Date(base + 2000).toISOString(), participantId);
  sessionIds.push(session.id);
  await scoreSessionFixture(prisma, session, 'A', base + 2000);
  const trend = await buildTrendSeries(prisma, f.competencyId, participantId);
  assert.equal(trend.state, 'reportable');
  assert.equal(trend.points.length, 3);
  assert.ok(trend.points.every((p) => Number.isInteger(p.percent) && typeof p.answeredCount === 'number'));
  assert.ok(['stable', 'improving', 'declining', 'mixed'].includes(trend.direction));
});

test('recommendations: drill creates a startable latihan submateri package + session (201), empty body is 400', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('AND');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  /** @type {string[]} */
  const drillPackageIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds: [`pkg-${tag}`, ...drillPackageIds], configIds: [`cfg-${tag}`], sessionIds });
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}-` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
  }));
  const f = await fixture(prisma, { tag, questionCount: 3 });

  const { registerAnalyticsRoutes } = await import('../src/routes/analytics.js');
  const { createRouter } = await import('../src/http/router.js');
  const router = createRouter();
  // TTL 0: this test inserts rows directly, so nothing would invalidate a warm entry (AUD-138).
  const { createAnalyticsCache } = await import('../src/repositories/analytics-cache.js');
  registerAnalyticsRoutes(router, {
    prisma,
    pool: db.pool,
    nowIso: () => new Date().toISOString(),
    analyticsCache: createAnalyticsCache({ ttlMs: 0 }),
  });
  const call = async (method, path, body) => {
    const match = router.match(method, path);
    assert.ok(match && 'handler' in match, `no route for ${method} ${path}`);
    return match.handler({ params: match.params, body, query: new URL(path, 'http://localhost').searchParams });
  };

  // Empty array: 400 (min_items), no rows written.
  await assert.rejects(call('POST', '/recommendations/drill', { competencyIds: [] }),
    (error) => error.code === 'VALIDATION_FAILED' && error.details.fields.some((f) => f.rule === 'min_items'));
  // Unknown id: 400 (exists), no rows written.
  await assert.rejects(call('POST', '/recommendations/drill', { competencyIds: ['TWK.TIDAK.ADA'] }),
    (error) => error.code === 'VALIDATION_FAILED' && error.details.fields.some((f) => f.rule === 'exists'));
  assert.equal(await prisma.package.count({ where: { id: { startsWith: 'pkg-drill-' } } }), 0, 'a refused drill writes nothing');

  const { status, data } = await call('POST', '/recommendations/drill', { competencyIds: [f.competencyId] });
  assert.equal(status, 201);
  assert.ok(data.sessionId && data.packageId);
  sessionIds.push(data.sessionId);
  drillPackageIds.push(data.packageId);

  const pkgRow = await prisma.package.findUnique({ where: { id: data.packageId } });
  assert.equal(pkgRow.mode, 'latihan');
  const versionRow = await prisma.packageVersion.findFirst({ where: { packageId: data.packageId } });
  const definition = JSON.parse(versionRow.definitionJson);
  assert.deepEqual(
    { kind: definition.kind, repeatPolicy: definition.repeatPolicy, competencyIds: definition.competencyIds },
    { kind: 'submateri', repeatPolicy: 'allow_repeat', competencyIds: [f.competencyId] },
    'kind submateri, repeatPolicy allow_repeat (RECOMMENDATION_ENGINE §5)',
  );
  // The session exists and is startable: its runner serves the fixture's roster.
  const sessionRow = await prisma.session.findUnique({ where: { id: data.sessionId } });
  assert.equal(sessionRow.status, 'open');
  assert.equal(sessionRow.mode, 'latihan');
  const runner = await loadRunner(prisma, data.sessionId, Date.now());
  assert.equal(runner.questions.length, 3, 'the drill roster is the fixture stock (itemCount caps at the smaller)');
});

test('recommendations: materialOffer returns all three union states', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANE');
  const migrator = await migratorConnection();
  const materialIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds: [], configIds: [], sessionIds: [] });
    await prisma.material.deleteMany({ where: { id: { in: materialIds } } }).catch(() => undefined);
    await migrator.client.query(
      'DELETE FROM "material_version" WHERE "materialId" = ANY($1::text[])',
      [materialIds],
    ).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
  }));

  const competencyId = `TWK.${tag}-${randomUUID().slice(0, 8)}`;
  const parentId = `TWK.P${tag}`;
  await prisma.competency.create({ data: { id: parentId, test: 'TWK', label: 'domain', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null } });
  await prisma.competency.create({ data: { id: competencyId, test: 'TWK', label: 'leaf', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId } });
  const mk = async (id, scope, status, approvalVersion) => {
    materialIds.push(id);
    await prisma.material.create({
      data: {
        id, title: `m ${id}`, contentType: 'conceptual', scopeJson: JSON.stringify(scope), status,
        provenanceJson: JSON.stringify({ kind: 'manual' }), version: 1, sourcesJson: '[]',
        ...(approvalVersion !== null ? { approvalVersion, approvedAt: new Date().toISOString() } : {}),
      },
    });
    await migrator.client.query(
      `INSERT INTO "material_version" ("materialId", version, "bodyJson") VALUES ($1, 1, $2)`,
      [id, JSON.stringify({ body: 'b' })],
    );
  };

  // 1. none: nothing in scope.
  assert.deepEqual(await materialOffer(db.pool, competencyId), { status: 'none', action: 'generate_material' });

  // 2. draft_available: a draft exists (leaf scope).
  await mk(`mat-d-${tag}`, { kind: 'competency', competencyId }, 'draft', null);
  assert.deepEqual(await materialOffer(db.pool, competencyId), { status: 'draft_available', materialId: `mat-d-${tag}`, hint: 'setujui_dulu' });

  // 3. available: approved at the current version (domain scope on the parent still binds the leaf).
  await mk(`mat-a-${tag}`, { kind: 'domain', competencyId: parentId }, 'approved', 1);
  const offer = await materialOffer(db.pool, competencyId);
  assert.equal(offer.status, 'available');
  assert.equal(offer.materialId, `mat-a-${tag}`);
  assert.equal(offer.version, 1);
  assert.equal(typeof offer.title, 'string');

  // An approved material whose approvalVersion lags its version is NOT recommendable (§1).
  await prisma.material.update({ where: { id: `mat-a-${tag}` }, data: { version: 2 } });
  const stale = await materialOffer(db.pool, competencyId);
  assert.equal(stale.status, 'draft_available', 'the approval no longer binds the current version');
});

/**
 * E78 / ANALYTICS_ENGINE §5–§6.2: with two distinct version triples in the set, the snapshot's
 * perTest cells describe only the first triple rather than averaging across incompatible rule sets;
 * `comparability` still lists every triple present.
 */
test('analytics: a snapshot with two version triples never averages across them', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANM');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, {
      packageIds: [`pkg-${tag}A`, `pkg-${tag}B`],
      configIds: [`cfg-${tag}A`, `cfg-${tag}B`],
      sessionIds,
    });
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}A-` } } }).catch(() => undefined);
    await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}B-` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { startsWith: `pt-${tag}` } } }).catch(() => undefined);
  }));

  const participantId = await participantFor(prisma, tag);
  const fA = await fixture(prisma, { tag: `${tag}A`, questionCount: 5 });
  await approveConfig(prisma, fA.configId, { configId: fA.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
  const base = Date.parse('2026-11-10T08:00:00.000Z');
  // First triple (A): every answer keyed B → 100% TWK accuracy.
  const first = await createSession(prisma, fA, 'tryout', new Date(base).toISOString(), participantId);
  sessionIds.push(first.session.id);
  const resultA = await scoreSessionFixture(prisma, first.session, 'B', base);

  // Second triple (B): a different configId/version, every answer keyed A → 0% TWK accuracy.
  // Its competency is a different leaf so it cannot affect A's perCompetency bucket.
  const fB = await fixture(prisma, { tag: `${tag}B`, questionCount: 5 });
  await prisma.examConfig.update({ where: { id: fB.configId }, data: { configVersion: 2_000_000_001 } });
  await prisma.packageVersion.update({ where: { packageId_version: { packageId: fB.version.packageId, version: 1 } }, data: { examConfigVersion: 2_000_000_001 } });
  await approveConfig(prisma, fB.configId, { configId: fB.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
  const second = await createSession(prisma, fB, 'tryout', new Date(base + 1000).toISOString(), participantId);
  sessionIds.push(second.session.id);
  await scoreSessionFixture(prisma, second.session, 'A', base + 1000);

  const snapshot = await buildAnalyticsSnapshot(prisma, participantId);
  assert.equal(snapshot.configId, fA.configId, 'the snapshot names the first triple');
  assert.equal(snapshot.comparability.mixed, true);
  assert.equal(snapshot.comparability.versions.length, 2);
  assert.equal(snapshot.comparability.versions.reduce((sum, v) => sum + v.sessionCount, 0), 2);
  // Regression (e4704be5): the old code merged A and B → 50% TWK with sessionCount 2.
  assert.equal(snapshot.perTest.TWK.percent, resultA.byTest.TWK.earned > 0 ? 100 : 0);
  assert.equal(snapshot.perTest.TWK.sessionCount, 1);
  assert.equal(snapshot.perTest.TWK.answeredCount, 5);
  assert.equal(snapshot.responseTime.answeredCount, 5, 'response time is scoped to the same triple');
  assert.deepEqual(Object.keys(snapshot.perCompetency), [fA.competencyId], 'competency cells exclude the other triple');
});

/**
 * ANALYTICS_ENGINE §5: a trend series plots one version triple — the latest-submitted session's —
 * and stays `insufficient_data` below three sessions of that same triple. Mixed triples must never
 * produce a reportable direction.
 */
test('analytics: trend ignores sessions from other version triples', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = taxonomyTag('ANT');
  const migrator = await migratorConnection();
  /** @type {string[]} */
  const sessionIds = [];
  /** @type {string[]} */
  const configIds = [];
  /** @type {string[]} */
  const packageIds = [];
  t.after(releaseAfter(migrator, db, async () => {
    await cleanup(migrator, prisma, { packageIds, configIds, sessionIds });
    for (const prefix of ['A', 'B']) {
      await prisma.question.deleteMany({ where: { id: { startsWith: `q-${tag}${prefix}-` } } }).catch(() => undefined);
    }
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.participant.deleteMany({ where: { id: { startsWith: `pt-${tag}` } } }).catch(() => undefined);
  }));

  // One competency shared by both fixtures, so the trend scope covers sessions from both triples.
  const participantId = await participantFor(prisma, tag);
  const competencyId = `TWK.${tag}${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`;
  await prisma.competency.create({
    data: { id: competencyId, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  const buildTriple = async (suffix, configVersion) => {
    const f = await fixture(prisma, { tag: `${tag}${suffix}`, questionCount: 5 });
    await prisma.question.updateMany({ where: { competencyId: f.competencyId }, data: { competencyId } });
    await prisma.examConfig.update({ where: { id: f.configId }, data: { configVersion } });
    await prisma.packageVersion.update({
      where: { packageId_version: { packageId: f.version.packageId, version: 1 } },
      data: { examConfigVersion: configVersion },
    });
    await approveConfig(prisma, f.configId, { configId: f.configId, acknowledgedWarnings: ACKS }, new Date().toISOString());
    configIds.push(f.configId);
    packageIds.push(f.version.packageId);
    return f;
  };
  const fA = await buildTriple('A', 1);
  const fB = await buildTriple('B', 2_000_000_001);
  const base = Date.parse('2026-11-10T08:00:00.000Z');
  const score = async (f, selected, offset) => {
    const { session } = await createSession(prisma, f, 'tryout', new Date(base + offset).toISOString(), participantId);
    sessionIds.push(session.id);
    await scoreSessionFixture(prisma, session, selected, base + offset);
    return session.id;
  };

  // Two sessions of triple A (older) and one session of triple B (latest).
  const a1 = await score(fA, 'A', 0);
  const a2 = await score(fA, 'B', 1000);
  const b1 = await score(fB, 'A', 2000);
  const short = await buildTrendSeries(prisma, competencyId, participantId);
  assert.equal(short.state, 'insufficient_data', 'one session of the latest triple is below the ≥3 gate');
  assert.deepEqual(short.points.map((p) => p.sessionId), [b1], 'the latest triple is chosen');

  // Two more sessions of triple B make that triple reportable on its own (3 sessions of B).
  const b2 = await score(fB, 'A', 3000);
  const b3 = await score(fB, 'A', 4000);
  const trend = await buildTrendSeries(prisma, competencyId, participantId);
  assert.equal(trend.state, 'reportable');
  assert.deepEqual(trend.points.map((p) => p.sessionId), [b1, b2, b3], 'only the chosen triple is plotted');
  assert.ok(!trend.points.some((p) => p.sessionId === a1 || p.sessionId === a2), 'older triple sessions are excluded');
});
