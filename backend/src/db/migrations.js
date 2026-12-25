/**
 * Start-up schema gate (DEPLOYMENT_AND_BACKUP §1.2 step 3, AUD-128). It never migrates: migrations are an operator
 * step under the migration role. It proves the database has every migration this checkout ships, and refuses to
 * serve with a stated remedy otherwise. The app role holds `SELECT` on `_prisma_migrations` only.
 */

import { readdir } from 'node:fs/promises';

/**
 * Migrations on disk that the database has not recorded as finished.
 * @param {string[]} local directory names under `prisma/migrations`
 * @param {string[]} applied `migration_name` values recorded as finished
 * @returns {string[]}
 */
export function pendingMigrations(local, applied) {
  const done = new Set(applied);
  return local.filter((name) => !done.has(name)).sort();
}

/**
 * Read the migration names this checkout ships.
 * @param {URL} directory `prisma/migrations`
 * @returns {Promise<string[]>}
 */
async function shippedMigrations(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name)).map((entry) => entry.name);
}

/**
 * Refuse to continue when the database is behind this checkout.
 * @param {{query: (text: string) => Promise<{rows: {migration_name: string}[]}>}} pool
 * @param {URL} directory `prisma/migrations`
 * @returns {Promise<void>}
 */
export async function assertMigrationsApplied(pool, directory) {
  const local = await shippedMigrations(directory);
  const { rows } = await pool.query('SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL');
  const pending = pendingMigrations(local, rows.map((row) => row.migration_name));
  if (pending.length > 0) {
    throw new Error(
      `The database is behind this checkout: ${pending.length} migration(s) not applied (${pending.join(', ')}). ` +
        'Run `npm run migrate:deploy` under the migration role, then start again (DEPLOYMENT_AND_BACKUP §1.2).',
    );
  }
}
