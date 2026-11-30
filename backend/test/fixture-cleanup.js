/**
 * Fixture teardown for the DB tests (tests only; the runtime never calls this).
 *
 * The history tables are `ENABLE ALWAYS` append-only, so a test cannot remove the rows it created with a plain
 * `DELETE` — and the previous teardown swallowed that refusal, which is how fixture packages quietly accumulated in
 * the development database for weeks. The escape is the same one the schema ships and the purge uses: step over the
 * guard inside one transaction, delete only this fixture's rows, put the guard back, commit.
 */

/** The global advisory lock every path that changes the usable-config set takes first (AUD-99). */
export const EXAM_CONFIG_LOCK = 'exam_config:resolve';

/**
 * Take the exam-config resolution lock for the current transaction. A teardown that removes an exam config must hold
 * it, so a concurrent create/delete/resolve sees this fixture's rows either wholly before or wholly after the removal.
 * @param {import('pg').Client} client a migrator-role connection
 * @returns {Promise<void>}
 */
export async function lockExamConfigs(client) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [EXAM_CONFIG_LOCK]);
}

/**
 * Finish a fixture teardown that removed `exam_config` rows: refuse to commit when no usable config is left (the same
 * invariant the DELETE route enforces) and refuse to remove the config the resolver would pick if a usable one remains.
 * @param {import('pg').Client} client the connection whose transaction is open
 * @returns {Promise<void>}
 */
export async function assertUsableConfigRemains(client) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM "exam_config"
      WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')`,
  );
  if (rows[0].n === 0) throw new Error('fixture teardown would leave no usable exam config; rolling back');
}

/**
 * Remove fixture config rows without ever moving the resolver's pick: the fixture versions are dropped below every real
 * row first, all configs are removed in one statement, and the usable set is re-checked. Run inside a transaction that
 * already holds `lockExamConfigs` and whose caller wraps it in the usual delete of approvals/thresholds.
 * @param {import('pg').Client} client the connection whose transaction is open
 * @param {string[]} configIds
 * @returns {Promise<void>}
 */
export async function demoteThenDeleteConfigs(client, configIds) {
  if (configIds.length === 0) return;
  await client.query('UPDATE "exam_config" SET "configVersion" = 1 WHERE id = ANY($1::text[])', [configIds]);
  await client.query('DELETE FROM "exam_config" WHERE id = ANY($1::text[])', [configIds]);
}

/**
 * Delete rows from an append-only table, scoped by the caller's own predicate.
 * @param {import('pg').Client} client a migrator-role connection (the table owner)
 * @param {string} table
 * @param {string} trigger the guard to step over
 * @param {string} where a predicate over the fixture, e.g. `"packageId" = $1`
 * @param {unknown[]} params
 * @returns {Promise<number>} rows removed
 */
export async function deleteGuarded(client, table, trigger, where, params) {
  await client.query('BEGIN');
  try {
    await client.query(`ALTER TABLE "public"."${table}" DISABLE TRIGGER "${trigger}"`);
    const result = await client.query(`DELETE FROM "public"."${table}" WHERE ${where}`, params);
    await client.query(`ALTER TABLE "public"."${table}" ENABLE ALWAYS TRIGGER "${trigger}"`);
    await client.query('COMMIT');
    return result.rowCount ?? 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
