/**
 * Backup settings and restore routes (AUD-21): folder validation, retention ranges, the explicit restore
 * confirmation and the client record shape. Fakes stand in for the service, so no database or archive runs.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRouter } from '../src/http/router.js';
import { registerBackupRoutes } from '../src/routes/backups.js';
import { registerRestoreRoutes } from '../src/routes/restores.js';
import { registerSettingsRoutes } from '../src/routes/settings.js';

/** Invoke a registered route the way the server does. */
async function call(router, method, urlPath, body) {
  const match = router.match(method, urlPath);
  assert.ok(match && 'handler' in match, `no route for ${method} ${urlPath}`);
  return match.handler({ params: match.params, body, query: new URL(urlPath, 'http://localhost').searchParams });
}

const record = {
  id: 'bkp_1', mode: 'manual', startedAt: '2026-12-26T09:00:00.000Z', finishedAt: '2026-12-26T09:00:01.000Z',
  status: 'succeeded', filePath: '/tmp/a.sql', fileSizeBytes: 2048, failureReason: null, schemaVersion: 14,
};

test('a folder that is not absolute, missing or unwritable is refused field by field', async () => {
  const router = createRouter();
  const saved = [];
  const settings = {
    read: async () => ({ folder: '/tmp', keepLastN: 7, maxAgeDays: 30, dataLocation: '/data' }),
    save: async (input) => { saved.push(input); },
  };
  registerSettingsRoutes(router, { settings });

  const good = await mkdtemp(path.join(tmpdir(), 'tryoutsim-settings-'));
  try {
    await call(router, 'PUT', '/settings/backup', { folder: good, keepLastN: 3, maxAgeDays: 10 });
    assert.deepEqual(saved.at(-1), { folder: good, keepLastN: 3, maxAgeDays: 10 });

    for (const [body, field] of [
      [{ folder: 'relative/dir', keepLastN: 3, maxAgeDays: 10 }, 'folder'],
      [{ folder: path.join(good, 'missing'), keepLastN: 3, maxAgeDays: 10 }, 'folder'],
      [{ folder: good, keepLastN: 0, maxAgeDays: 10 }, 'keepLastN'],
      [{ folder: good, keepLastN: 3, maxAgeDays: 3651 }, 'maxAgeDays'],
      [{ folder: good, keepLastN: 3.5, maxAgeDays: 10 }, 'keepLastN'],
    ]) {
      await assert.rejects(call(router, 'PUT', '/settings/backup', body), (error) => {
        assert.equal(error.code, 'VALIDATION_FAILED');
        assert.ok(error.details.fields.some((entry) => entry.field === field), `expected a ${field} field error`);
        return true;
      });
    }
  } finally {
    await rm(good, { recursive: true, force: true });
  }
});

test('a backup run uses the stored folder and retention and answers with the client record', async () => {
  const router = createRouter();
  const calls = [];
  const backup = {
    create: async (input) => { calls.push(input); return record; },
    list: async () => [record],
  };
  const settings = { read: async () => ({ folder: '/tmp/out', keepLastN: 4, maxAgeDays: 9, dataLocation: '/data' }), save: async () => {} };
  registerBackupRoutes(router, { backup, settings });

  const created = await call(router, 'POST', '/backups', undefined);
  assert.equal(created.status, 202);
  assert.deepEqual(created.data, { id: 'bkp_1', createdAt: record.startedAt, status: 'succeeded', reason: null, sizeBytes: 2048 });
  assert.deepEqual(calls.at(-1), { mode: 'manual', directory: '/tmp/out', retention: { keep: 4, maxAgeDays: 9 } });

  const listed = await call(router, 'GET', '/backups', undefined);
  assert.equal(listed.data.items.length, 1);
});

test('restore validation never writes and a restore requires the explicit confirmation', async () => {
  const router = createRouter();
  const performed = [];
  const restore = {
    validate: async (archivePath) => ({ compatible: archivePath.endsWith('.sql'), schemaVersion: '14', checks: [] }),
    perform: async (archivePath) => { performed.push(archivePath); return { restoreId: 'rst_1', recoveryPath: '/tmp/rec.sql' }; },
  };
  registerRestoreRoutes(router, { restore });

  const validation = await call(router, 'POST', '/restores/validate', { archivePath: '/tmp/a.sql' });
  assert.equal(validation.data.compatible, true);
  assert.deepEqual(performed, [], 'validation must not perform a restore');

  await assert.rejects(call(router, 'POST', '/restores', { archivePath: '/tmp/a.sql' }), (error) => {
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.details.fields[0].field, 'confirm');
    return true;
  });
  assert.deepEqual(performed, [], 'an unconfirmed request must not perform a restore');

  const done = await call(router, 'POST', '/restores', { archivePath: '/tmp/a.sql', confirm: true });
  assert.equal(done.status, 202);
  assert.equal(done.data.restoreId, 'rst_1');
  assert.deepEqual(performed, ['/tmp/a.sql']);
});
