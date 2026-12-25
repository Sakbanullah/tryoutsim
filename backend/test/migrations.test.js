/**
 * Start-up schema gate (AUD-128): the database must have every migration this checkout ships, and a pending one is a
 * start failure with a remedy, never a half-working server.
 */

import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { assertMigrationsApplied, pendingMigrations } from '../src/db/migrations.js';

test('pendingMigrations lists only names the database has not finished', () => {
  assert.deepEqual(
    pendingMigrations(['20260101000000_a', '20260102000000_b', '20260103000000_c'], ['20260101000000_a', '20260103000000_c']),
    ['20260102000000_b'],
  );
  assert.deepEqual(pendingMigrations(['20260101000000_a'], ['20260101000000_a']), []);
});

test('assertMigrationsApplied passes on a current database and fails with the remedy on a pending one', async () => {
  const directory = new URL('../prisma/migrations/', import.meta.url);
  const applied = (await readdir(directory)).filter((name) => /^\d{14}_/.test(name));
  const currentPool = { query: async () => ({ rows: applied.map((migration_name) => ({ migration_name })) }) };
  await assertMigrationsApplied(currentPool, directory);
  await assert.rejects(
    assertMigrationsApplied({ query: async () => ({ rows: [] }) }, directory),
    /The database is behind this checkout/,
  );
});
