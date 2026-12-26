/**
 * The backup service (AUD-21): a verified archive is renamed into place and recorded; an empty or
 * unverifiable dump records `failed` and raises `backup_failed`; concurrent runs are refused; a
 * successful run prunes only automatic archives. `dump` and the folder are injected, so no
 * PostgreSQL binary runs here.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REQUIRED_TABLES, readManifest } from '../src/domain/backup.js';
import { createBackupService } from '../src/services/backup.js';

/** A dump body that passes verification. */
function sql() {
  return [
    '--',
    '-- PostgreSQL database dump',
    ...REQUIRED_TABLES.map((table) => `CREATE TABLE public."${table}" (`),
    '-- PostgreSQL database dump complete',
  ].join('\n');
}

/** The one table the service writes, in memory. */
function fakePrisma() {
  const rows = [];
  return {
    rows,
    backupRecord: {
      create: async ({ data }) => {
        rows.push(data);
        return data;
      },
      findMany: async () => [...rows].reverse(),
    },
  };
}

/** A service over a fresh temporary folder. */
async function setup({ dump = async (target) => writeFile(target, sql(), 'utf8') } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'tryoutsim-backup-'));
  const prisma = fakePrisma();
  const events = [];
  const service = createBackupService({
    prisma,
    directory,
    schemaVersion: 12,
    dump,
    now: () => Date.parse('2026-12-26T09:00:00Z'),
    notify: async (event) => { events.push(event); },
  });
  return { directory, prisma, events, service, done: () => rm(directory, { recursive: true, force: true }) };
}

test('a verified archive carries a manifest, is renamed into place, recorded and announced', async () => {
  const ctx = await setup();
  try {
    const run = await ctx.service.create({ mode: 'manual' });
    assert.equal(run.status, 'succeeded');
    assert.equal(run.failureReason, null);
    assert.equal((await readdir(ctx.directory)).length, 1, 'no .part file is left behind');
    const name = (await readdir(ctx.directory))[0];
    assert.match(name, /^tryoutsim-\d{8}T\d{6}Z-manual\.sql$/);
    const text = await readFile(path.join(ctx.directory, name), 'utf8');
    assert.equal(readManifest(text)?.schemaVersion, 12);
    assert.equal(readManifest(text)?.bytes, text.length - text.indexOf('\n') - 1);
    assert.equal(ctx.prisma.rows.at(-1).status, 'succeeded');
    assert.deepEqual(ctx.events.map((event) => event.type), ['backup_succeeded']);
  } finally {
    await ctx.done();
  }
});

test('an empty dump is a failed run with the reason recorded and never a file', async () => {
  const ctx = await setup({ dump: async (target) => writeFile(target, '', 'utf8') });
  try {
    const run = await ctx.service.create({ mode: 'automatic' });
    assert.equal(run.status, 'failed');
    assert.match(run.failureReason, /empty archive/);
    assert.deepEqual(await readdir(ctx.directory), []);
    assert.equal(ctx.prisma.rows.at(-1).status, 'failed');
    assert.deepEqual(ctx.events.map((event) => event.type), ['backup_failed']);
  } finally {
    await ctx.done();
  }
});

test('a dump that misses a required table is refused before the rename', async () => {
  const ctx = await setup({ dump: async (target) => writeFile(target, sql().replace('CREATE TABLE public."session" (', ''), 'utf8') });
  try {
    const run = await ctx.service.create({ mode: 'manual' });
    assert.equal(run.status, 'failed');
    assert.match(run.failureReason, /table_missing:session/);
    assert.deepEqual(await readdir(ctx.directory), []);
  } finally {
    await ctx.done();
  }
});

test('a second run while one is in flight is refused as conflict', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const ctx = await setup({
    dump: async (target) => {
      await gate;
      await writeFile(target, sql(), 'utf8');
    },
  });
  try {
    const first = ctx.service.create({ mode: 'manual' });
    await assert.rejects(ctx.service.create({ mode: 'manual' }), (error) => error.code === 'CONFLICT' && error.details.reason === 'backup_in_progress');
    release();
    assert.equal((await first).status, 'succeeded');
  } finally {
    await ctx.done();
  }
});

test('a verified run prunes old automatic archives but keeps manual ones', async () => {
  const ctx = await setup();
  try {
    const day = 24 * 60 * 60 * 1000;
    const old = new Date(Date.parse('2026-12-26T09:00:00Z') - 60 * day);
    for (const name of ['tryoutsim-20260101T000000Z-automatic.sql', 'tryoutsim-20260102T000000Z-manual.sql']) {
      await writeFile(path.join(ctx.directory, name), 'x', 'utf8');
      await import('node:fs/promises').then((fs) => fs.utimes(path.join(ctx.directory, name), old, old));
    }
    await ctx.service.create({ mode: 'automatic' });
    const names = await readdir(ctx.directory);
    assert.equal(names.some((name) => name.includes('20260101T000000Z-automatic')), false, 'the old automatic archive was pruned');
    assert.equal(names.some((name) => name.includes('20260102T000000Z-manual')), true, 'the manual archive stays');
    assert.equal(names.filter((name) => name.endsWith('.sql')).length, 2, 'the new archive plus the manual one');
  } finally {
    await ctx.done();
  }
});
