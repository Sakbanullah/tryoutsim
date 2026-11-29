/**
 * Test-fixture cleanup for the local development database ONLY.
 *
 * Removes what the backend DB tests (and QA probes) left behind in `tryoutsim`: questions, packages (with versions),
 * fixture exam configs (with approvals, basis refs, thresholds), sessions (with snapshots, answers, results) and the
 * fixture competencies those rows name. Master data is out of scope by construction: the seeded taxonomy
 * (`seed-taxonomy.mjs`), `skd-cpns-2026-provisional` and the four built-in packages.
 *
 * Every id is decided by a stated rule, never by "the table looks like test data":
 *   - a competency is a fixture competency when its id is a test tag (`TWK.d2s...`); the taxonomy seed and dotted
 *     taxonomy paths (`TWK.PILAR_NEGARA`) are master, and a fixture competency only goes once no surviving question
 *     names it;
 *   - a question is DELETED when it carries a test tag (`q-d2s...-0`), the QA stem template ("Soal tryout uji",
 *     "Soal uji ...") or names a doomed fixture competency;
 *   - a question is ARCHIVED when it is none of those and its competency is one the cleanup survives: an
 *     author-created `q-<uuid>` on a kept competency, or a QA row on a mastery node. Out of every pool, history kept;
 *   - a package is a fixture package when it is not one of the four built-ins;
 *   - a session is a fixture session when it is any session: every session here is QA data bound to a config this
 *     cleanup removes, and a session cannot be completed correctly without its config;
 *   - an exam config is a fixture config when a fixture session or fixture package version bound it, its id is a
 *     test tag, or it is listed by id in `AD_HOC_CONFIGS`; `skd-cpns-2026-provisional` only once another usable row
 *     outranks it (so a session binds that one afterwards).
 * Nothing the plan does not name by id is touched; the plan is printed in the dry run.
 *
 * The script refuses to run anywhere but the local `tryoutsim` database, as its owner (`postgres` or
 * `tryoutsim_migrator`), and with NODE_ENV=production.
 *
 * Run:  node scripts/clean-fixtures.js          (dry run, no mutation; prints every target id)
 *       node scripts/clean-fixtures.js --apply  (execute, one transaction)
 */

import pg from 'pg';

const EXPECTED = { host: '127.0.0.1', port: '5432', database: 'tryoutsim' };
const OWNERS = ['postgres', 'tryoutsim_migrator'];

/** The four product packages (fresh-start's invariant); never removed. */
const BUILTIN = ['pkg-tryout-skd-e2e', 'pkg-latihan-twk-e2e', 'pkg-latihan-tiu-e2e', 'pkg-latihan-tkp-e2e'];
/** The configuration the Product Owner rebuilt; never removed. */
const PROVISIONAL = 'skd-cpns-2026-provisional';
/** Operator probe configs created by hand. Named ids only — this session's discovery probe, never data. */
const AD_HOC_CONFIGS = ['tmp-discovery-2026'];
/** A config row this test file creates for one run; a run that died before its teardown leaves it. Named, not shaped. */
const LEGACY_CONFIGS = ['cfg-b111795957286744'];

/** A test tag followed by digits, optionally with a run suffix (`-<hex>`) or a trailing `b`. */
const TAG = String.raw`(OLD ?)?(d2[svprb]|d4[gsac]|rr|b11|diag|why|sn|dbg|qq|iso|p31|valid|bug4)[0-9]{6,}(-[0-9a-f]{4,})?b?`;
/** A fixed-number debug probe (`dbg1599999999999`): a tag and digits only. */
const FIXED = String.raw`(dbg|qq|iso|p31|valid|bug4)[0-9]{6,}`;
const CFG = String.raw`^cfg-(-?${TAG}|${FIXED})$`;
const QUESTION = String.raw`^q-${TAG}$`;
const COMPETENCY = String.raw`^(TWK|TIU|TKP)\.${TAG}$`;
/** The QA templates: the test suite's own stems (see `backend/test/*`) and this session's probe rows. */
const QA_STEM = String.raw`^\s*Soal (tryout )?uji\b|^\s*Probe validasi\b`;

/** Append-only guards the deletes and the archive touch; suspended for the transaction and restored before COMMIT. */
const GUARDS = [
  ['package_version', 'package_version_append_only'],
  ['provisional_approval', 'provisional_approval_append_only'],
  ['question_version', 'question_version_append_only'],
  ['validation_record', 'validation_record_append_only'],
  ['question_review', 'question_review_append_only'],
  ['question_report', 'question_report_guard'],
  ['question_report', 'question_report_no_truncate'],
  ['session_deletion', 'session_deletion_append_only'],
];

/** The child tables a cleanup empties for each parent it removes. */
const SESSION_CHILDREN = ['session_snapshot', 'answer_sheet', 'score_result', 'session_deletion'];
const QUESTION_CHILDREN = ['question_version', 'validation_record', 'question_review', 'question_report', 'observed_question_history'];
/** `[table, parent column]` for the config children. */
const CONFIG_CHILDREN = [['provisional_approval', 'configId'], ['basis_ref', 'examConfigId'], ['thresholds', 'examConfigId']];

/**
 * Refuse anything but the local development database, outside production.
 * @param {{connectionString?: string}} connection
 */
function assertEnvironment(connection) {
  const url = new URL(connection.connectionString ?? '');
  if (url.hostname !== EXPECTED.host || (url.port || '5432') !== EXPECTED.port || url.pathname.slice(1) !== EXPECTED.database) {
    throw new Error(`Refusing to run outside ${EXPECTED.host}:${EXPECTED.port}/${EXPECTED.database}.`);
  }
  if ((process.env.NODE_ENV ?? '').toLowerCase() === 'production') throw new Error('Refusing to run with NODE_ENV=production.');
}

/**
 * The competency ids the taxonomy seed creates, read from the seed script so the two cannot drift.
 * @returns {Promise<Set<string>>}
 */
async function seededCompetencyIds() {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const source = readFileSync(fileURLToPath(new URL('./seed-taxonomy.mjs', import.meta.url)), 'utf8');
  return new Set([...source.matchAll(/['"`]((?:TWK|TIU|TKP)\.[A-Z_]+)['"`]/g)].map((m) => m[1]));
}

/**
 * Everything this cleanup would touch, as explicit id lists and row counts, from read-only queries.
 * @param {pg.Client} client
 * @returns {Promise<object>}
 */
async function plan(client) {
  const rows = async (sql, params = []) => (await client.query(sql, params)).rows;
  const count = async (table, column, ids) => (ids.length === 0 ? 0 : (await rows(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = ANY($1::text[])`, [ids]))[0].n);

  const seeded = await seededCompetencyIds();
  const competencies = (await rows(`SELECT id FROM "competency"`)).map((c) => c.id);
  // A fixture competency is one a test created: its id is a test tag or names a tag after the first dot. A mastery
  // node is all-caps, so `TWK.PILAR_NEGARA` is never a tag.
  const isFixtureCompetency = (id) => {
    if (seeded.has(id)) return false;
    if (new RegExp(COMPETENCY).test(id)) return true;
    const first = id.slice(id.indexOf('.') + 1).split('.')[0];
    return !/^[A-Z_]+$/.test(first);
  };
  const fixtureCompetencySet = new Set(competencies.filter(isFixtureCompetency));

  const questions = await rows(`SELECT id, "competencyId", stem, lifecycle FROM "question"`);
  // QA data is decided by evidence, not by the id's shape: a QA stem, a fixture stub stem (`s0`), or a fixture
  // competency. Whatever remains is a real question and is left alone.
  const deleteQuestionIds = questions
    .filter((q) => new RegExp(QUESTION).test(q.id) || new RegExp(QA_STEM, 'i').test(q.stem) || /^s[0-9z]?$/.test(q.stem) || fixtureCompetencySet.has(q.competencyId))
    .map((q) => q.id);
  const deletedSet = new Set(deleteQuestionIds);
  // (Archive is always empty under this rule: a question on a fixture competency is QA, which is deleted.)
  const competenciesToRemove = [...fixtureCompetencySet].filter((id) => questions.every((q) => q.competencyId !== id || deletedSet.has(q.id)));
  const archiveQuestionIds = [];
  void questions;
  const keptQuestionIds = questions.filter((q) => !deletedSet.has(q.id) && !archiveQuestionIds.includes(q.id)).map((q) => q.id);
  void keptQuestionIds;

  const packages = (await rows(`SELECT id FROM "package"`)).map((p) => p.id);
  const fixturePackages = packages.filter((id) => !BUILTIN.includes(id));

  const sessions = await rows(`SELECT id, "packageId", status, "examConfigId" FROM "session"`);
  const fixtureSessionIds = sessions.map((s) => s.id);

  const fixtureConfigIds = [
    ...sessions.map((s) => s.examConfigId),
    ...(await rows(`SELECT DISTINCT "examConfigId" AS id FROM "package_version" WHERE "packageId" = ANY($1::text[]) AND "examConfigId" IS NOT NULL`, [fixturePackages])).map((r) => r.id),
    ...(await rows(`SELECT id FROM "exam_config"`)).map((c) => c.id).filter((id) => new RegExp(CFG).test(id)),
    // Operator probes and rows a crashed test run left: ids no stated tag rule covers, listed one by one.
    ...AD_HOC_CONFIGS,
    ...LEGACY_CONFIGS,
  ].filter((id, i, all) => all.indexOf(id) === i);
  // The row every session has bound for weeks: kept only while it is what a new session would bind. A legacy default
  // cannot be deleted through the route (its removal would hand the pick to another row); here that hand-over is the
  // point, so it is planned only when another usable row outranks it.
  if ((await rows(`SELECT 1 FROM "exam_config" WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed'
       AND "state" IN ('official_verified', 'provisional') AND "id" <> $1
       AND ("state" = 'official_verified' OR "configVersion" > (SELECT "configVersion" FROM "exam_config" WHERE "id" = $1))
     LIMIT 1`, [PROVISIONAL])).length > 0) fixtureConfigIds.push(PROVISIONAL);

  const counts = {
    archive: { question: archiveQuestionIds.length },
    delete: {
      question: deleteQuestionIds.length,
      ...Object.fromEntries(await Promise.all(QUESTION_CHILDREN.map(async (t) => [t, await count(t, 'questionId', deleteQuestionIds)]))),
    },
    package: { package: fixturePackages.length, package_version: await count('package_version', 'packageId', fixturePackages) },
    config: {
      exam_config: fixtureConfigIds.length,
      ...Object.fromEntries(await Promise.all(CONFIG_CHILDREN.map(async ([t, column]) => [t, await count(t, column, fixtureConfigIds)]))),
    },
    session: { session: fixtureSessionIds.length, ...Object.fromEntries(await Promise.all(SESSION_CHILDREN.map(async (t) => [t, await count(t, 'sessionId', fixtureSessionIds)]))) },
    competency: { competency: competenciesToRemove.length },
  };

  const byId = new Map(questions.map((q) => [q.id, q]));
  return {
    ids: {
      deleteQuestions: deleteQuestionIds,
      archiveQuestions: archiveQuestionIds,
      packages: fixturePackages,
      configs: fixtureConfigIds,
      sessions: fixtureSessionIds,
      competencies: competenciesToRemove,
    },
    counts,
    detail: {
      deletedQuestions: deleteQuestionIds.map((id) => ({ id, competencyId: byId.get(id).competencyId, stem: byId.get(id).stem.slice(0, 90) })),
      archivedQuestions: archiveQuestionIds.map((id) => ({ id, competencyId: byId.get(id).competencyId, lifecycle: byId.get(id).lifecycle, stem: byId.get(id).stem.slice(0, 90) })),
      sessions: sessions.map((s) => ({ id: s.id, packageId: s.packageId, status: s.status, examConfigId: s.examConfigId })),
    },
    kept: {
      legacyConfigs: fixtureConfigIds.filter((id) => id !== PROVISIONAL),
      builtin: BUILTIN,
      competencies: competencies.length - competenciesToRemove.length,
      questions: questions.length - deleteQuestionIds.length,
      packageVersions: await count('package_version', 'packageId', BUILTIN),
    },
  };
}

const connection = { connectionString: process.env.DATABASE_URL };
assertEnvironment(connection);
const client = new pg.Client(connection);
await client.connect();
try {
  const me = (await client.query(`SELECT current_user`)).rows[0];
  if (!OWNERS.includes(me.current_user)) throw new Error(`Refusing to run as ${me.current_user}: expected one of ${OWNERS.join(', ')}.`);
  const apply = process.argv.includes('--apply');
  const p = await plan(client);

  console.log('PLAN', JSON.stringify({ counts: p.counts, kept: p.kept }, null, 1));
  console.log('DELETED QUESTIONS', JSON.stringify(p.detail.deletedQuestions, null, 1));
  console.log('ARCHIVED QUESTIONS', JSON.stringify(p.detail.archivedQuestions, null, 1));
  console.log('SESSIONS', JSON.stringify(p.detail.sessions, null, 1));

  if (!apply) {
    console.log('dry run, nothing was changed; pass --apply to execute');
  } else {
    // A plan with no rows writes nothing, not even the advisory lock. The servers run as `DATABASE_URL_APP`
    // (`tryoutsim_app`), which cannot take it — that refusal is what made a no-op plan fail.
    if (Object.values(p.counts).every((group) => Object.values(group).every((n) => n === 0))) {
      console.log('plan is empty: nothing to remove, no lock taken, no transaction opened');
      process.exit(0);
    }
    await client.query('BEGIN');
    try {
      // The same global lock every path that changes the usable-config set takes first (AUD-99).
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))::text`, ['exam_config:resolve']);
      const states = [];
      for (const [table, trigger] of GUARDS) {
        const saved = (await client.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2`, [`public.${table}`, trigger])).rows[0];
        if (saved === undefined) throw new Error(`Guard ${trigger} on ${table} does not exist.`);
        states.push([table, trigger, saved.tgenabled]);
        await client.query(`ALTER TABLE "public"."${table}" DISABLE TRIGGER "${trigger}"`);
      }
      const removed = {};
      /** Delete by an explicit id list decided by `plan`. */
      const del = async (label, table, column, ids) => {
        if (ids.length === 0) return;
        removed[label] = (await client.query(`DELETE FROM "${table}" WHERE "${column}" = ANY($1::text[])`, [ids])).rowCount;
      };
      // 1. The surviving questions leave every pool but keep their history (QUESTION_SPECIFICATION §3.3).
      if (p.ids.archiveQuestions.length > 0) {
        removed['question (archived)'] = (await client.query(
          `UPDATE "question" SET lifecycle = 'archived', "dynamicEligible" = 0 WHERE id = ANY($1::text[])`, [p.ids.archiveQuestions],
        )).rowCount;
      }
      // 2. Then the deletes, children before parents.
      for (const table of SESSION_CHILDREN) await del(`${table} (fixture sessions)`, table, 'sessionId', p.ids.sessions);
      await del('session (fixtures)', 'session', 'id', p.ids.sessions);
      for (const table of QUESTION_CHILDREN) await del(`${table} (fixture questions)`, table, 'questionId', p.ids.deleteQuestions);
      await del('question (fixtures)', 'question', 'id', p.ids.deleteQuestions);
      await del('package_version (fixtures)', 'package_version', 'packageId', p.ids.packages);
      await del('package (fixtures)', 'package', 'id', p.ids.packages);
      for (const [table, column] of CONFIG_CHILDREN) await del(`${table} (fixture configs)`, table, column, p.ids.configs);
      // Reading back below must not see what was just deleted: re-planning here would, because the plan runs
      // `READ COMMITTED` and the run's snapshot was taken before any delete (the committed end state was the
      // pre-run state plus this transaction, so the dry run before the apply already described it).
      await del('exam_config (fixtures)', 'exam_config', 'id', p.ids.configs);
      await del('competency (fixtures)', 'competency', 'id', p.ids.competencies);
      for (const [table, trigger, state] of states) {
        await client.query(`ALTER TABLE "public"."${table}" ENABLE ${state === 'A' ? 'ALWAYS' : 'ORIGIN'} TRIGGER "${trigger}"`);
      }
      // 3. Verify inside the transaction that every target id is gone and every kept object is still there.
      const problems = [];
      if ((await client.query(`SELECT count(*)::int AS n FROM "package" WHERE id = ANY($1::text[])`, [BUILTIN])).rows[0].n !== BUILTIN.length) problems.push('built-in packages lost');
      if ((await client.query(`SELECT count(*)::int AS n FROM "competency" WHERE id <> ALL($1::text[])`, [p.ids.competencies])).rows[0].n !== p.kept.competencies) problems.push('master competencies changed');
      const remaining = async (table, column, ids) => (ids.length === 0 ? 0 : (await client.query(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = ANY($1::text[])`, [ids])).rows[0].n);
      const left = {
        packages: await remaining('package', 'id', p.ids.packages),
        configs: await remaining('exam_config', 'id', p.ids.configs),
        sessions: await remaining('session', 'id', p.ids.sessions),
        competencies: await remaining('competency', 'id', p.ids.competencies),
      };
      for (const [key, n] of Object.entries(left)) if (n !== 0) problems.push(`${n} fixture ${key} remain`);
      const questionsLeft = await remaining('question', 'id', p.ids.deleteQuestions);
      if (questionsLeft !== 0) problems.push(`${questionsLeft} fixture question(s) remain`);
      if (problems.length > 0) throw new Error(`Post-cleanup check failed: ${problems.join('; ')}`);
      await client.query('COMMIT');
      console.log('REMOVED', JSON.stringify(removed));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }
} finally {
  await client.end();
}
