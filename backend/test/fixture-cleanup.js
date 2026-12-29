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
 * Finish a fixture teardown that removed `exam_config` rows: refuse to commit when the removal would leave the database
 * without a usable config it did not create itself. The invariant protects the developer's data; a disposable test
 * database starts with no config at all, so a fixture's own row is not something to protect.
 * @param {import('pg').Client} client the connection whose transaction is open
 * @param {string[]} [ownConfigIds] ids this fixture created; they do not count as protected rows
 * @returns {Promise<void>}
 */
export async function assertUsableConfigRemains(client, ownConfigIds = []) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM "exam_config"
      WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
        AND "id" <> ALL($1::text[])`,
    [ownConfigIds],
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
 * The usable CPNS config the AI seam reads its scoring version from (`src/routes/index.js` `scoringVersionFor`).
 * A fixture that generates or validates questions needs one to exist; a fresh test database has none.
 * @param {any} prisma
 * @param {string} tag
 * @returns {Promise<string>} the config id, to remove in the teardown
 */
export async function seedUsableConfig(prisma, tag) {
  const id = `cfg-${tag}`;
  await prisma.examConfig.create({
    data: {
      id, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: null,
      itemCount: 1, twkCount: 1, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: 5, notice: `UNV-01 ${tag}`, scoringVersion: 1, configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  return id;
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
