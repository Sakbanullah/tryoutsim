/**
 * One-off fresh start for the local development database ONLY (PURGE_SPEC §3, Product Owner decision 2026-11-14).
 *
 * Not part of the app and never imported by it. It runs as the PostgreSQL superuser because two of the operations it
 * needs are superuser work: suspending the `ENABLE ALWAYS` append-only guards, and removing rows they protect. Every
 * step — the trigger suspension, every DELETE, the trigger restoration, and the invariant checks — happens inside ONE
 * transaction. The guards are `ALTER TABLE … DISABLE / ENABLE <mode>` statements, which PostgreSQL makes
 * transaction-local: a rollback restores them, and a COMMIT needs them already restored.
 *
 * Run:  node scripts/fresh-start.js --apply
 * Without `--apply` it only prints the plan.
 */

import pg from 'pg';

/** The only database this script may ever write to. */
const EXPECTED = { host: '127.0.0.1', port: '5432', database: 'tryoutsim' };

/**
 * Read the connection target from the environment, refusing anything that is not the local development database.
 * @returns {{host: string, port: string, database: string}}
 */
function target() {
  const raw = process.env.DATABASE_URL;
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('DATABASE_URL is not set (superuser role).');
  const url = new URL(raw);
  const found = { host: url.hostname, port: url.port || '5432', database: decodeURIComponent(url.pathname.slice(1)) };
  const mismatch = Object.entries(EXPECTED).filter(([key, value]) => found[key] !== value);
  if (mismatch.length > 0) {
    throw new Error(`Refusing to run: ${found.host}:${found.port}/${found.database}; expected ${EXPECTED.host}:${EXPECTED.port}/${EXPECTED.database}.`);
  }
  return found;
}

/** The guards that stop this purge. Nothing else is suspended. */
const GUARDS = [
  ['validation_record', 'validation_record_append_only'],
  ['question_version', 'question_version_append_only'],
  ['question_review', 'question_review_append_only'],
  ['package_version', 'package_version_append_only'],
  ['question_report', 'question_report_guard'],
];

/** Deletions, children before parents. */
const REMOVE = [
  ['question_report', `DELETE FROM "question_report"`],
  ['validation_record', `DELETE FROM "validation_record"`],
  ['question_version', `DELETE FROM "question_version"`],
  ['question_review', `DELETE FROM "question_review"`],
  ['answer_sheet', `DELETE FROM "answer_sheet"`],
  ['score_result', `DELETE FROM "score_result"`],
  ['session_snapshot', `DELETE FROM "session_snapshot"`],
  ['session', `DELETE FROM "session"`],
  ['generation_batch', `DELETE FROM "generation_batch"`],
  ['generation_job', `DELETE FROM "generation_job"`],
  ['package_version (custom)', `DELETE FROM "package_version" WHERE "packageId" IN (SELECT id FROM "package" WHERE source = 'custom')`],
  ['package (custom)', `DELETE FROM "package" WHERE source = 'custom'`],
  ['question', `DELETE FROM "question"`],
];

/** Tables whose row counts must not change. */
const KEEP = ['exam_config', 'basis_ref', 'thresholds', 'provisional_approval', 'provider', 'secret_ref',
  'ai_routing', 'competency', 'material', 'material_version', 'notification', 'backup_record', 'session_deletion'];

/** Count a DELETE statement's rows without deleting: the same statement, turned into a count. */
const countSql = (sql) => sql.replace(/^DELETE FROM /, 'SELECT count(*)::int AS n FROM ');

/**
 * Row counts for the plan and for the kept tables.
 * @param {pg.Client} client
 */
async function snapshot(client) {
  const remove = {};
  for (const [label, sql] of REMOVE) remove[label] = (await client.query(countSql(sql))).rows[0].n;
  const keep = {};
  for (const table of KEEP) keep[table] = (await client.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n;
  return { remove, keep };
}

/** The current enable state of every guarded trigger, read from the catalogue. */
async function guardStates(client) {
  /** @type {Record<string, string>} */
  const states = {};
  for (const [table, trigger] of GUARDS) {
    const { rows } = await client.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2 AND NOT tgisinternal`,
      [`public.${table}`, trigger],
    );
    if (rows.length === 0) throw new Error(`Guard ${trigger} on ${table} does not exist.`);
    states[`${table}.${trigger}`] = rows[0].tgenabled;
  }
  return states;
}

/** Print a table of counts. */
function show(title, counts) {
  console.log(`\n${title}`);
  for (const [label, value] of Object.entries(counts)) console.log(`  ${label.padEnd(28)} ${String(value).padStart(6)}`);
}

const { host, port, database } = target();
const apply = process.argv.includes('--apply');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const identity = (await client.query('SELECT current_user, session_user, current_database(), inet_server_addr()::text AS addr, inet_server_port() AS port')).rows[0];
  const superuser = (await client.query(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`)).rows[0]?.rolsuper === true;
  if (identity.current_user !== 'postgres' || identity.session_user !== 'postgres' || !superuser) {
    throw new Error(`Refusing to run: current_user=${identity.current_user}, session_user=${identity.session_user}, superuser=${superuser}.`);
  }
  if (identity.current_database !== database || identity.addr !== '127.0.0.1/32' || Number(identity.port) !== 5432) {
    throw new Error(`Refusing to run: connected to ${identity.current_database} at ${identity.addr}:${identity.port}.`);
  }
  console.log(`Target verified: ${identity.current_user} (superuser) → ${identity.addr}:${identity.port}/${identity.current_database}`);

  const before = await snapshot(client);
  const triggersBefore = await guardStates(client);
  show('BEFORE — rows to remove', before.remove);
  show('BEFORE — tables to keep', before.keep);
  show('BEFORE — guarded triggers (A = ALWAYS, O = ORIGIN, R = REPLICA)', triggersBefore);

  if (!apply) {
    console.log('\nDry run finished; nothing was changed.');
  } else {
    console.log('\nAPPLY — one transaction');
    await client.query('BEGIN');
    try {
      // 1. Suspend exactly the guards this purge trips, remembering their original mode.
      for (const [table, trigger] of GUARDS) {
        await client.query(`ALTER TABLE "public"."${table}" DISABLE TRIGGER "${trigger}"`);
      }
      // 2. Delete everything in scope.
      const removed = {};
      for (const [label, sql] of REMOVE) removed[label] = (await client.query(sql)).rowCount;
      // 3. Restore every guard to its saved mode; DEPTABLE resets to ORIGIN.
      for (const [table, trigger] of GUARDS) {
        const mode = { A: 'ALWAYS', R: 'REPLICA', O: 'ORIGIN' }[triggersBefore[`${table}.${trigger}`]];
        if (mode === undefined) throw new Error(`Unknown saved mode for ${trigger}.`);
        await client.query(`ALTER TABLE "public"."${table}" ENABLE ${mode} TRIGGER "${trigger}"`);
      }
      // 4. Verify the restore and the invariants *inside* the transaction; any mismatch rolls everything back.
      const triggersAfter = await guardStates(client);
      for (const key of Object.keys(triggersBefore)) {
        if (triggersAfter[key] !== triggersBefore[key]) throw new Error(`Trigger ${key} is ${triggersAfter[key]}, expected ${triggersBefore[key]}.`);
      }
      const invariants = (await client.query(`
        SELECT (SELECT count(*) FROM "question")::int AS questions,
               (SELECT count(*) FROM "question_version")::int AS versions,
               (SELECT count(*) FROM "validation_record")::int AS validations,
               (SELECT count(*) FROM "question_review")::int AS reviews,
               (SELECT count(*) FROM "package" WHERE source = 'custom')::int AS custom_packages,
               (SELECT count(*) FROM "package" WHERE source = 'builtin')::int AS builtin_packages,
               (SELECT count(*) FROM "package_version")::int AS package_versions,
               (SELECT count(*) FROM "generation_job")::int AS jobs,
               (SELECT count(*) FROM "generation_batch")::int AS batches,
               (SELECT count(*) FROM "session")::int AS sessions,
               (SELECT count(*) FROM "answer_sheet")::int AS answers`)).rows[0];
      const expected = {
        questions: 0, versions: 0, validations: 0, reviews: 0, custom_packages: 0, builtin_packages: 4,
        package_versions: 4, jobs: 0, batches: 0, sessions: 0, answers: 0,
      };
      for (const [key, value] of Object.entries(expected)) {
        if (invariants[key] !== value) throw new Error(`Invariant ${key} is ${invariants[key]}, expected ${value}.`);
      }
      const after = await snapshot(client);
      const drifted = Object.keys(before.keep).filter((table) => after.keep[table] !== before.keep[table]);
      if (drifted.length > 0) throw new Error(`Kept tables changed: ${drifted.join(', ')}.`);
      // 5. Commit only now that triggers and invariants are proven.
      await client.query('COMMIT');
      show('REMOVED', removed);
      show('AFTER — rows in the removed scope', after.remove);
      show('AFTER — tables kept (unchanged)', after.keep);
      show('TRIGGERS — after commit, same as before', await guardStates(client));
    } catch (error) {
      await client.query('ROLLBACK');
      console.error(`\nROLLED BACK — ${error instanceof Error ? error.message : String(error)}`);
      const now = await snapshot(client);
      show('Current state after rollback', now.remove);
      process.exitCode = 1;
    }
  }
} finally {
  await client.end();
}
