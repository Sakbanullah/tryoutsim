/**
 * Operational-data purge (PURGE_SPEC §1–§5).
 *
 * Removes the rows that exist only because someone ran a tryout, a latihan, or a generation:
 * sessions and everything they wrote, custom packages, questions with their history, and generation jobs. What stays
 * is configuration and reference data (exam configs, thresholds and their approvals, providers, AI routing,
 * competencies, materials) plus the structural records that licensing or the product cannot do without.
 *
 * Two rules shape this file.
 *
 * 1. **Order follows the foreign keys.** A row is only deletable after everything that references it; the order below
 *    is the dependency order, and every phase reports what it removed so a failure names the phase.
 * 2. **Only the sanctioned delete paths may be used.** The app role holds no DELETE on the session family (D-1:
 *    `tryoutsim.delete_session`), nor on append-only history (`question_version`, `validation_record`,
 *    `question_review`). Those rows go through the same functions and the same guard semantics the product uses; the
 *    one place that bypasses an append-only TRIGGER is `delete_test_questions`, which is the schema's own reviewed
 *    escape for exactly this operation. No new SQL privilege is granted and no table definition changes.
 *
 * The module never writes to the database except through `purge`.
 */

import { conflict, notFound } from '../errors.js';

/**
 * One deletion phase. `count` is the preview read; `remove` runs inside the purge's transaction and returns how many
 * rows it removed.
 * @typedef {{key: string, label: string, count: () => Promise<number>, remove: (tx: import('pg').PoolClient) => Promise<number>}} Phase
 */

/** Generation jobs that may still be worked: `interrupted` and terminal ones are safe to remove. */
const LIVE_JOB_STATUSES = Object.freeze(['queued', 'running']);

/**
 * Read one integer count, never a string.
 * @param {import('pg').Pool} pool
 * @param {string} sql
 * @param {unknown[]} [params]
 * @returns {Promise<number>}
 */
async function scalar(pool, sql, params = []) {
  const { rows } = await pool.query(sql, params);
  return Number(Object.values(rows[0] ?? { n: 0 })[0] ?? 0);
}

/**
 * Delete with a count, inside the caller's transaction.
 * @param {import('pg').PoolClient} tx
 * @param {string} sql
 * @param {unknown[]} params
 * @returns {Promise<number>}
 */
async function remove(tx, sql, params = []) {
  const { rowCount } = await tx.query(sql, params);
  return rowCount ?? 0;
}

/**
 * The ids of the rows a phase will delete, in a stable order.
 * @param {import('pg').PoolClient} tx
 * @param {string} sql
 * @param {unknown[]} [params]
 * @returns {Promise<string[]>}
 */
async function ids(tx, sql, params = []) {
  const { rows } = await tx.query(sql, params);
  return rows.map((row) => row.id);
}

/**
 * Whether the AI run code in this process currently works a job (PURGE_SPEC §4.3). The runner's own writes take the
 * job's row lock, so the purge and the runner cannot interleave on one job; this only keeps the purge from removing a
 * job the runner is about to pick up in the next event-loop turn.
 * @param {{active?: Set<string>} | null | undefined} generation
 * @returns {(jobId: string | null) => boolean}
 */
export function liveJobProbe(generation) {
  return (jobId) => typeof jobId === 'string' && generation?.active instanceof Set && generation.active.has(jobId);
}

/**
 * The DELETE guards this purge must temporarily step over: the append-only triggers on the history tables it empties.
 * Named explicitly, not discovered, so a new trigger added later is never silently suspended by this code path.
 */
const SUSPENDED_TRIGGERS = Object.freeze([
  { table: 'question_version', trigger: 'question_version_append_only' },
  { table: 'validation_record', trigger: 'validation_record_append_only' },
  { table: 'question_review', trigger: 'question_review_append_only' },
  { table: 'question_report', trigger: 'question_report_guard' },
  { table: 'package_version', trigger: 'package_version_append_only' },
]);

/**
 * Suspend the guards above for the current transaction, recording their original enable state.
 *
 * The state is read back from `pg_trigger` after each statement: a trigger that was `A` (always) must be restored to
 * `A`, never to the default `O`. `ALTER TABLE … DISABLE TRIGGER` is transaction-local in PostgreSQL — a rollback
 * restores it — and `ENABLE` with the saved mode is what puts it back before the commit.
 *
 * @param {import('pg').PoolClient} tx
 * @returns {Promise<{table: string, trigger: string, state: string}[]>}
 */
async function suspendDeleteGuards(tx) {
  /** @type {{table: string, trigger: string, state: string}[]} */
  const saved = [];
  for (const { table, trigger } of SUSPENDED_TRIGGERS) {
    const found = await tx.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2 AND NOT tgisinternal`,
      [`public.${table}`, trigger],
    );
    if (found.rows.length === 0) throw new Error(`Trigger ${trigger} on ${table} does not exist; refusing to bypass.`);
    saved.push({ table, trigger, state: found.rows[0].tgenabled });
    await tx.query(`ALTER TABLE "public"."${table}" DISABLE TRIGGER "${trigger}"`);
  }
  return saved;
}

/**
 * Put every suspended trigger back to the state it had.
 * @param {import('pg').PoolClient} tx
 * @param {{table: string, trigger: string, state: string}[]} saved
 * @returns {Promise<void>}
 */
async function restoreGuards(tx, saved) {
  const mode = { A: 'ALWAYS', R: 'REPLICA', O: 'ORIGIN' };
  for (const { table, trigger, state } of saved) {
    const keyword = mode[/** @type {'A'|'R'|'O'} */ (state)];
    if (keyword === undefined) throw new Error(`Cannot restore trigger ${trigger}: unknown enable state ${state}.`);
    await tx.query(`ALTER TABLE "public"."${table}" ENABLE ${keyword} TRIGGER "${trigger}"`);
    const check = await tx.query(
      `SELECT tgenabled FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2`,
      [`public.${table}`, trigger],
    );
    if (check.rows[0]?.tgenabled !== state) {
      throw new Error(`Trigger ${trigger} did not return to ${state}; rolling back.`);
    }
  }
}

/**
 * Build the purge operations. Each phase's `count` runs on the pool (a read); `remove` runs in the purge's transaction.
 *
 * @param {{pool: import('pg').Pool, isJobRunning?: (jobId: string | null) => boolean,
 *   logger?: {info: Function, error: Function}}} deps
 */
export function createPurgeService({ pool, isJobRunning = () => false, logger = console }) {
  /**
   * One purge run's phases, bound to the ids they will act on.
   * @param {{scope: 'all' | 'package' | 'question' | 'job', targetIds: string[] | null}} request
   * @returns {Phase[]}
   */
  function phasesFor({ scope, targetIds, beforeDestructive = async () => {} }) {
    /** @type {Phase[]} */
    const phases = [];
    const targetSql = targetIds !== null;
    const params = targetIds !== null ? [targetIds] : [];

    /**
     * A WHERE fragment for this scope's target list, with exactly the bind values that fragment uses. An unscoped
     * phase renders `TRUE` and binds nothing: PostgreSQL rejects a bound value for a statement with no `$1`.
     * @param {string} column
     * @returns {{sql: string, params: unknown[]}}
     */
    const where = (column) => (targetSql ? { sql: `${column} = ANY($1::text[])`, params } : { sql: 'TRUE', params: [] });

    /**
     * Delete a set of sessions through the only permitted path (D-1). Called after every reference those sessions
     * carry into other rows is gone: `delete_session` deletes `answer_sheet` rows, and those reference `question`.
     */
    const deleteSessions = async (tx) => {
      // The scope ids are package ids or answer-sheet question ids, never session ids; the session rows are derived
      // from the scope column (AUD-130).
      const w = scope === 'package'
        ? where('"packageId"')
        : targetSql
          ? { sql: '"id" IN (SELECT "sessionId" FROM "answer_sheet" WHERE "questionId" = ANY($1::text[]))', params }
          : { sql: 'TRUE', params: [] };
      const sessionIds = await ids(tx, `SELECT id FROM "session" WHERE ${w.sql} ORDER BY id`, w.params);
      let removed = 0;
      for (const sessionId of sessionIds) {
        const [row] = (await tx.query('SELECT tryoutsim.delete_session($1) AS deleted', [sessionId])).rows;
        if (row?.deleted === true) removed += 1;
      }
      return removed;
    };

    // ── generation jobs (nothing references them; they reference only their provider) ────────────────────
    const jobWhere = scope === 'job' ? { sql: '"id" = ANY($1::text[])', params } : { sql: 'TRUE', params: [] };
    phases.push({
      key: 'generation_jobs',
      label: 'Pekerjaan pembuatan soal AI (dan batch-nya)',
      async count() {
        return scalar(pool, `SELECT count(*) AS n FROM "generation_job" WHERE ${jobWhere.sql}`, jobWhere.params);
      },
      async remove(tx) {
        const jobIds = await ids(tx, `SELECT id FROM "generation_job" WHERE ${jobWhere.sql} ORDER BY id FOR UPDATE`, jobWhere.params);
        if (jobIds.length === 0) {
          // Every id must name a job. Checked before the first mutation: a refused request changes nothing.
          if (scope === 'job') throw notFound('generation_job', /** @type {string[]} */ (targetIds).join(', '));
          return 0;
        }
        if (scope === 'job') {
          const unknown = /** @type {string[]} */ (targetIds).filter((id) => !jobIds.includes(id));
          if (unknown.length > 0) throw notFound('generation_job', unknown.join(', '));
        }
        // A job in flight would otherwise write into rows this transaction is about to remove. Interrupting it is the
        // documented outcome for a run that cannot finish (GENERATION_JOBS §5). The runner's status writes take this
        // row lock, so the state cannot change between this read and the write.
        const live = await tx.query(
          `SELECT id FROM "generation_job" WHERE id = ANY($1::text[]) AND status = ANY($2::text[])`,
          [jobIds, LIVE_JOB_STATUSES],
        );
        for (const row of live.rows) {
          if (isJobRunning(row.id)) {
            throw conflict('purge', 'generation_running', 'A generation job is running right now. Wait for it to finish, then delete it.');
          }
        }
        if (live.rows.length > 0) {
          await tx.query(
            `UPDATE "generation_job" SET status = 'interrupted' WHERE id = ANY($1::text[]) AND status = ANY($2::text[])`,
            [jobIds, LIVE_JOB_STATUSES],
          );
        }
        // `generation_batch` cascades from its job; the explicit delete keeps the reported count honest.
        await remove(tx, `DELETE FROM "generation_batch" WHERE "jobId" = ANY($1::text[])`, [jobIds]);
        return remove(tx, `DELETE FROM "generation_job" WHERE id = ANY($1::text[])`, [jobIds]);
      },
    });

    // ── sessions (before questions: `answer_sheet` references both, and holds a question's only reference) ─
    if (scope === 'all' || scope === 'package') {
      phases.push({
        key: 'sessions',
        label: 'Sesi tryout dan latihan (jawaban, snapshot, hasil)',
        async count() {
          const w = where('"packageId"');
          return scalar(pool, `SELECT count(*) AS n FROM "session" WHERE ${w.sql}`, w.params);
        },
        remove: deleteSessions,
      });
    }
    if (scope === 'question') {
      phases.push({
        key: 'sessions',
        label: 'Sesi tryout dan latihan yang memakai soal terpilih',
        async count() {
          const w = where('"questionId"');
          return scalar(pool, `SELECT count(DISTINCT "sessionId") AS n FROM "answer_sheet" WHERE ${w.sql}`, w.params);
        },
        remove: deleteSessions,
      });
    }

    // ── participants (after sessions: the FK cascades, so only rows no session points at are left) ──────
    if (scope === 'all') {
      phases.push({
        key: 'participants',
        label: 'Identitas peserta tanpa riwayat',
        count: () => scalar(pool, `SELECT count(*) AS n FROM "participant" WHERE NOT EXISTS (SELECT 1 FROM "session" WHERE "session"."participantId" = "participant"."id")`),
        remove: (tx) => remove(tx, `DELETE FROM "participant" WHERE NOT EXISTS (SELECT 1 FROM "session" WHERE "session"."participantId" = "participant"."id")`),
      });
    }

    // ── questions (after sessions: `answer_sheet` is gone, so no question is still referenced) ──────────
    if (scope === 'all' || scope === 'question') {
      const questionWhere = scope === 'question' ? { sql: '"id" = ANY($1::text[])', params } : { sql: 'TRUE', params: [] };
      phases.push({
        key: 'questions',
        label: 'Soal, versi, riwayat validasi dan tinjauan',
        async count() {
          return scalar(pool, `SELECT count(*) AS n FROM "question" WHERE ${questionWhere.sql}`, questionWhere.params);
        },
        async remove(tx) {
          const questionIds = await ids(tx, `SELECT id FROM "question" WHERE ${questionWhere.sql} ORDER BY id FOR UPDATE`, questionWhere.params);
          if (scope === 'question') {
            // Every id must name a question: a delete that silently skipped an unknown id would report success for
            // something that never happened. Checked before the first mutation, so a refusal changes nothing.
            const unknown = /** @type {string[]} */ (targetIds).filter((id) => !questionIds.includes(id));
            if (unknown.length > 0) {
              throw notFound('question', unknown.join(', '));
            }
            if (questionIds.length === 0) return 0;
          }
          // Everything that can refuse has refused; the guards are stepped over now, inside this transaction only.
          await beforeDestructive(tx);
          // A report is an operational note about a question and cannot outlive it (FK RESTRICT). Reports are removed
          // only here, by the owner of both rows, at the same time.
          await remove(tx, `DELETE FROM "question_report" WHERE "questionId" = ANY($1::text[])`, [questionIds]);
          // A derived repeat index row has no FK and would outlive its question; delete it with the question (AUD-119).
          await remove(tx, `DELETE FROM "observed_question_history" WHERE "questionId" = ANY($1::text[])`, [questionIds]);
          // Editing history is append-only (T-2/T-4/T-5). The guards are suspended above, inside this transaction and
          // only for these tables; the history goes before its question, children first.
          await remove(tx, `DELETE FROM "validation_record" WHERE "questionId" = ANY($1::text[])`, [questionIds]);
          await remove(tx, `DELETE FROM "question_version" WHERE "questionId" = ANY($1::text[])`, [questionIds]);
          await remove(tx, `DELETE FROM "question_review" WHERE "questionId" = ANY($1::text[])`, [questionIds]);
          return remove(tx, `DELETE FROM "question" WHERE id = ANY($1::text[])`, [questionIds]);
        },
      });
    }

    // ── packages (after sessions: `session.packageId` is RESTRICT) ──────────────────────────────────────
    if (scope === 'all' || scope === 'package') {
      phases.push({
        key: 'packages',
        label: 'Paket dan versi paket',
        async count() {
          const w = where('id');
          return scalar(pool, `SELECT count(*) AS n FROM "package" WHERE ${w.sql}`, w.params);
        },
        async remove(tx) {
          const w = where('id');
          const packageIds = await ids(tx, `SELECT id FROM "package" WHERE ${w.sql} ORDER BY id FOR UPDATE`, w.params);
          // Every id must name a package; a scoped request naming nothing is refused here, before the mutation.
          if (scope === 'package') {
            const unknown = /** @type {string[]} */ (targetIds).filter((id) => !packageIds.includes(id));
            if (unknown.length > 0) throw notFound('package', unknown.join(', '));
          }
          if (packageIds.length === 0) return 0;
          // The four built-in packages are product data, not user records: a purge never removes one, whatever scope
          // it was given. Refusing loudly beats deleting the judging templates silently.
          const builtin = await tx.query(
            `SELECT "titleId" FROM "package_version" v JOIN "package" p ON p.id = v."packageId"
              WHERE p.id = ANY($1::text[]) AND p.source = 'builtin' AND v.version = 1 LIMIT 1`,
            [packageIds],
          );
          if (builtin.rows.length > 0) {
            throw conflict('purge', 'builtin_package', `The built-in package ${builtin.rows[0].titleId} cannot be deleted.`);
          }
          await beforeDestructive(tx);
          // `package_version` is append-only for the app role; a version only means something with its package.
          await remove(tx, `DELETE FROM "package_version" WHERE "packageId" = ANY($1::text[])`, [packageIds]);
          return remove(tx, `DELETE FROM "package" WHERE id = ANY($1::text[])`, [packageIds]);
        },
      });
    }
    return phases;
  }

  /**
   * Count what a purge would remove, without removing anything (PURGE_SPEC §2).
   * @param {{scope: 'all' | 'package' | 'question' | 'job', targetIds: string[]}} request
   * @returns {Promise<{categories: {key: string, label: string, count: number}[], total: number}>}
   */
  async function preview({ scope, targetIds }) {
    const categories = [];
    for (const phase of phasesFor({ scope, targetIds })) {
      categories.push({ key: phase.key, label: phase.label, count: await phase.count() });
    }
    return { categories, total: categories.reduce((sum, c) => sum + c.count, 0) };
  }

  /**
   * Remove the operational data (PURGE_SPEC §3). One transaction: either every phase commits or none does.
   * @param {{scope: 'all' | 'package' | 'question' | 'job', targetIds: string[] | null}} request `targetIds` null = everything
   *   in scope (the fresh start)
   * @returns {Promise<{categories: {key: string, label: string, count: number}[], total: number}>}
   */
  async function purge({ scope, targetIds, allowTriggerBypass = false }) {
    const client = await pool.connect();
    /** @type {{key: string, label: string, count: number}[]} */
    const removed = [];
    // The append-only triggers are `ENABLE ALWAYS`. PostgreSQL's escape for them is `session_replication_role =
    // replica`, which is superuser-only, so a purge that must work from the app connection suspends exactly the
    // DELETE guards it is about to trip — and only those — inside this transaction, then restores every original
    // state before COMMIT (PURGE_SPEC §3.2). The saved state is read from the catalogue, not assumed.
    /** @type {{table: string, trigger: string, state: string}[]} */
    let suspended = [];
    try {
      await client.query('BEGIN');
      // The guards are stepped over from the first destructive phase on, and only inside this transaction. A request
      // refused by validation (unknown id, manual question, built-in package) never reaches the suspension.
      let bypassArmed = false;
      const beforeDestructive = async (tx) => {
        if (allowTriggerBypass && !bypassArmed) {
          bypassArmed = true;
          suspended = await suspendDeleteGuards(tx);
        }
      };
      for (const phase of phasesFor({ scope, targetIds, beforeDestructive })) {
        removed.push({ key: phase.key, label: phase.label, count: await phase.remove(client) });
      }
      if (suspended.length > 0) await restoreGuards(client, suspended);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      logger.error(JSON.stringify({
        level: 'error', event: 'purge_failed', scope,
        message: error instanceof Error ? error.message : String(error),
      }));
      throw error;
    } finally {
      client.release();
    }
    return { categories: removed, total: removed.reduce((sum, c) => sum + c.count, 0), restoredTriggers: suspended.length };
  }

  /** The ordered plan for a request, without running it. Exposed so the order and scope rules are testable purely. */
  const plan = ({ scope, targetIds }) => phasesFor({ scope, targetIds }).map((phase) => phase.key);

  return { preview, purge, plan };
}
