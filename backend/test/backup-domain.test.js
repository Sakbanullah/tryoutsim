/**
 * Archive contracts (AUD-21): naming, manifest round-trip, restore validation and retention. Pure
 * functions; no database, no pg_dump.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  archiveChecksum, backupFileName, buildManifest, MANIFEST_PREFIX, prunePlan, readManifest, REQUIRED_TABLES, validateArchive, withManifest,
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

/** A manifest that names `sql` honestly, so checksum and size checks pass unless a test overrides them. */
const manifest = (sql = body(), overrides = {}) => buildManifest({
  schemaVersion: 12,
  createdAt: '2026-12-26T09:00:00.000Z',
  sha256: archiveChecksum(sql),
  bytes: Buffer.byteLength(sql, 'utf8'),
  format: 'plain-sql',
  ...overrides,
});

/** A whole archive whose manifest matches its body. */
const archive = (sql = body(), overrides = {}) => withManifest(manifest(sql, overrides), sql);

test('the file name is sortable, UTC, and names the mode retention needs', () => {
  assert.equal(
    backupFileName({ at: Date.parse('2026-12-26T09:08:07.123Z'), mode: 'automatic' }),
    'tryoutsim-20261226T090807Z-automatic.sql',
  );
  assert.match(backupFileName({ at: Date.now(), mode: 'manual' }), /-manual\.sql$/);
});

test('the manifest survives a round trip and an archive without one is refused', () => {
  const sql = body();
  const text = archive(sql);
  assert.ok(text.startsWith(MANIFEST_PREFIX));
  assert.deepEqual(readManifest(text), manifest(sql));
  assert.equal(readManifest('DROP TABLE question;'), null);
  assert.equal(readManifest(`${MANIFEST_PREFIX}not json\nbody`), null);
});

test('validation refuses a newer archive, a missing table and a truncated dump', () => {
  const current = 12;
  assert.equal(validateArchive({ text: archive(), currentSchemaVersion: current }).ok, true);

  assert.deepEqual(validateArchive({ text: archive(body(), { schemaVersion: current + 1 }), currentSchemaVersion: current }), {
    ok: false, reason: 'archive_newer_than_app',
  });

  const missing = body().replace('CREATE TABLE public."score_result" (', '');
  assert.deepEqual(validateArchive({ text: archive(missing), currentSchemaVersion: current }), {
    ok: false, reason: 'table_missing:score_result',
  });

  const truncated = body().replace('-- PostgreSQL database dump complete', '');
  assert.deepEqual(validateArchive({ text: archive(truncated), currentSchemaVersion: current }), {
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
test('an edited archive fails the checksum, a commented-out table does not count, and psql meta-commands are refused', () => {
  const current = 12;
  const tampered = archive().replace('-- PostgreSQL database dump complete', 'DROP TABLE "session";\n-- PostgreSQL database dump complete');
  assert.deepEqual(validateArchive({ text: tampered, currentSchemaVersion: current }), {
    ok: false, reason: 'archive_checksum_mismatch',
  });

  const commented = body().replace('CREATE TABLE public."score_result" (', '-- CREATE TABLE public."score_result" (');
  assert.deepEqual(validateArchive({ text: archive(commented), currentSchemaVersion: current }), {
    ok: false, reason: 'table_missing:score_result',
  });

  // A psql meta-command has to sit inside the dump, before the closing line, or completeness fails first.
  const withTrailer = (line) => body().replace('-- PostgreSQL database dump complete', `${line}\n-- PostgreSQL database dump complete`);

  assert.deepEqual(validateArchive({ text: archive(withTrailer('\\! whoami')), currentSchemaVersion: current }), {
    ok: false, reason: 'archive_meta_command',
  });

  assert.deepEqual(validateArchive({ text: archive(withTrailer(`COPY "question" FROM PROGRAM 'id';`)), currentSchemaVersion: current }), {
    ok: false, reason: 'archive_copy_program',
  });

  assert.equal(validateArchive({ text: archive(withTrailer('\\.')), currentSchemaVersion: current }).ok, true);
});
