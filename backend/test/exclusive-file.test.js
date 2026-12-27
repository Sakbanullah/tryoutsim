/**
 * Exclusive dump targets (SEC-17): a predictable `.part` or recovery name must not let a planted link send the
 * dump over an unrelated file.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertReservedFile, reserveFile } from '../src/services/exclusive-file.js';

test('a reserved path refuses to be taken twice and stays the same file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-reserve-'));
  try {
    const target = path.join(directory, 'archive.sql.part');
    const reserved = await reserveFile(target);
    await assertReservedFile(target, reserved);
    await assert.rejects(reserveFile(target), /EEXIST/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a file swapped after reservation is detected before the content is trusted', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-reserve-'));
  try {
    const target = path.join(directory, 'recovery.sql');
    const reserved = await reserveFile(target);
    await unlink(target);
    await writeFile(target, 'planted', 'utf8');
    await assert.rejects(assertReservedFile(target, reserved), /replaced/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
