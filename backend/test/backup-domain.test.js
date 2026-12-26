/**
 * Archive contracts (AUD-21): naming, manifest round-trip, restore validation and retention. Pure
 * functions; no database, no pg_dump.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backupFileName, buildManifest, MANIFEST_PREFIX, prunePlan, readManifest, REQUIRED_TABLES, validateArchive, withManifest,
} from '../src/domain/backup.js';

/** A dump body that passes every structural check. */
function body() {
  return [
    '--',
    '-- PostgreSQL database dump',
    ...REQUIRED_TABLES.map((table) => `CREATE TABLE public."${table}" (`),
    '-- PostgreSQL database dump complete',
  ].join('\n');
}

const manifest = () => buildManifest({
  schemaVersion: 12, createdAt: '2026-12-26T09:00:00.000Z', sha256: 'a'.repeat(64), bytes: 100, format: 'plain-sql',
});

test('the file name is sortable, UTC, and names the mode retention needs', () => {
  assert.equal(
    backupFileName({ at: Date.parse('2026-12-26T09:08:07.123Z'), mode: 'automatic' }),
    'tryoutsim-20261226T090807Z-automatic.sql',
  );
  assert.match(backupFileName({ at: Date.now(), mode: 'manual' }), /-manual\.sql$/);
});

test('the manifest survives a round trip and an archive without one is refused', () => {
  const text = withManifest(manifest(), body());
  assert.ok(text.startsWith(MANIFEST_PREFIX));
  assert.deepEqual(readManifest(text), manifest());
  assert.equal(readManifest('DROP TABLE question;'), null);
  assert.equal(readManifest(`${MANIFEST_PREFIX}not json\nbody`), null);
});

test('validation refuses a newer archive, a missing table and a truncated dump', () => {
  const current = 12;
  assert.equal(validateArchive({ text: withManifest(manifest(), body()), currentSchemaVersion: current }).ok, true);

  const newer = manifest();
  newer.schemaVersion = current + 1;
  assert.deepEqual(validateArchive({ text: withManifest(newer, body()), currentSchemaVersion: current }), {
    ok: false, reason: 'archive_newer_than_app',
  });

  const missing = body().replace('CREATE TABLE public."score_result" (', '');
  assert.deepEqual(validateArchive({ text: withManifest(manifest(), missing), currentSchemaVersion: current }), {
    ok: false, reason: 'table_missing:score_result',
  });

  const truncated = body().replace('-- PostgreSQL database dump complete', '');
  assert.deepEqual(validateArchive({ text: withManifest(manifest(), truncated), currentSchemaVersion: current }), {
    ok: false, reason: 'dump_incomplete',
  });

  assert.deepEqual(validateArchive({ text: 'no manifest', currentSchemaVersion: current }), { ok: false, reason: 'manifest_unreadable' });
});

test('retention keeps the newest automatic archives up to the count and age, and never a manual one', () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.parse('2026-12-26T00:00:00Z');
  /** @param {string} name @param {number} daysAgo @param {'automatic'|'manual'} mode */
  const file = (name, daysAgo, mode) => ({ name, mode, mtimeMs: now - daysAgo * day });

  const files = [
    file('a1.sql', 0, 'automatic'), file('a2.sql', 1, 'automatic'), file('a3.sql', 2, 'automatic'),
    file('old.sql', 45, 'automatic'), file('m.sql', 60, 'manual'),
  ];
  assert.deepEqual(prunePlan(files, { keep: 2, maxAgeDays: 30, now }).sort(), ['a3.sql', 'old.sql']);
  assert.deepEqual(prunePlan(files, { keep: 10, maxAgeDays: 30, now }), ['old.sql'], 'age still drops an old automatic archive');
  assert.deepEqual(prunePlan(files, { keep: 10, maxAgeDays: 400, now }), [], 'a manual archive is never planned for deletion');
});
