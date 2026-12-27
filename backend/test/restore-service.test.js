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
    const result = await validateRestore({ archivePath: file, schemaVersion: 14 });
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
    const result = await validateRestore({ archivePath: file, schemaVersion: 14 });
    assert.equal(result.compatible, false);
    assert.equal(result.checks.find((check) => check.name === 'schema').passed, false);
    assert.match(result.checks.at(-1).message, /versi aplikasi yang lebih baru/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a missing archive is reported, never thrown', async () => {
  const result = await validateRestore({ archivePath: path.join(tmpdir(), 'does-not-exist.sql'), schemaVersion: 14 });
  assert.equal(result.compatible, false);
  assert.equal(result.checks[0].name, 'readable');
});

test('performing an incompatible restore refuses before the recovery dump or psql', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-restore-'));
  try {
    const file = path.join(directory, 'newer.sql');
    await writeFile(file, withManifest(manifest(99), body()), 'utf8');
    await assert.rejects(
      performRestore({
        archivePath: file, databaseUrl: 'postgresql://unused', directory, schemaVersion: 14,
        prisma: {}, notify: async () => {}, now: () => Date.now(),
      }),
      (error) => error.code === 'VALIDATION_FAILED' && /versi aplikasi/.test(error.message),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
