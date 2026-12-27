/**
 * Restore service (AUD-21): validation is read-only and names each failed check; execution refuses an
 * incompatible archive before touching the database or writing a recovery dump.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { archiveChecksum, buildManifest, REQUIRED_TABLES, withManifest } from '../src/domain/backup.js';
import { performRestore, validateRestore } from '../src/services/restore.js';

const body = () => [
  '-- PostgreSQL database dump',
  ...REQUIRED_TABLES.map((table) => `CREATE TABLE public.${table} (`),
  '-- PostgreSQL database dump complete',
].join('\n');

/** A manifest for the given schema version, over the body it names. */
const manifest = (schemaVersion) => {
  const sql = body();
  return buildManifest({
    schemaVersion,
    createdAt: '2026-12-26T09:00:00.000Z',
    sha256: archiveChecksum(sql),
    bytes: Buffer.byteLength(sql, 'utf8'),
    format: 'plain-sql',
  });
};

test('a compatible archive passes every check and reports its schema version', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  try {
    const file = path.join(directory, 'a.sql');
    await writeFile(file, withManifest(manifest(12), body()), 'utf8');
    const result = await validateRestore({ archivePath: file, archiveRoot: directory, schemaVersion: 14 });
    assert.equal(result.compatible, true);
    assert.equal(result.schemaVersion, '12');
    assert.deepEqual(result.checks.map((check) => check.passed), [true, true, true, true]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a newer archive is incompatible and the message names the cause', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  try {
    const file = path.join(directory, 'newer.sql');
    await writeFile(file, withManifest(manifest(15), body()), 'utf8');
    const result = await validateRestore({ archivePath: file, archiveRoot: directory, schemaVersion: 14 });
    assert.equal(result.compatible, false);
    assert.equal(result.checks.find((check) => check.name === 'schema').passed, false);
    assert.match(result.checks.at(-1).message, /versi aplikasi yang lebih baru/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a missing archive is reported, never thrown', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  try {
    const result = await validateRestore({ archivePath: path.join(directory, 'does-not-exist.sql'), archiveRoot: directory, schemaVersion: 14 });
    assert.equal(result.compatible, false);
    assert.equal(result.checks[0].name, 'readable');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an archive outside the configured folder, a relative path and a UNC path are refused before reading', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  const elsewhere = await mkdtemp(path.join(tmpdir(), 'tryoutsim-outside-'));
  let escapePath = null;
  try {
    const outside = path.join(elsewhere, 'a.sql');
    await writeFile(outside, withManifest(manifest(12), body()), 'utf8');
    // An existing file that climbs out with `..` resolves outside the root, so the location check refuses it.
    escapePath = path.join(directory, '..', `escape-${path.basename(directory)}.sql`);
    await writeFile(escapePath, withManifest(manifest(12), body()), 'utf8');
    for (const archivePath of [outside, 'a.sql', '\\\\server\\share\\a.sql', escapePath]) {
      const result = await validateRestore({ archivePath, archiveRoot: directory, schemaVersion: 14 });
      assert.equal(result.compatible, false, archivePath);
      assert.equal(result.checks[0].name, 'location', archivePath);
    }
  } finally {
    if (escapePath !== null) await rm(escapePath, { force: true });
    await rm(directory, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  }
});

test('performing an incompatible restore refuses before the recovery dump or psql', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  try {
    const file = path.join(directory, 'newer.sql');
    await writeFile(file, withManifest(manifest(99), body()), 'utf8');
    await assert.rejects(
      performRestore({
        archivePath: file, archiveRoot: directory, databaseUrl: 'postgresql://unused', directory, schemaVersion: 14,
        prisma: {}, notify: async () => {}, now: () => Date.now(),
      }),
      (error) => error.code === 'VALIDATION_FAILED' && /versi aplikasi/.test(error.message),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
