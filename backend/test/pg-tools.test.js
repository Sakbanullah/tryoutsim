/**
 * The role password reaches pg_dump/psql through the child environment, not argv (SEC-16): another local process
 * reading a command line must not learn it.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { pgDumpTo, psqlRestore } from '../src/services/pg-tools.js';

/** A spawn stand-in that records its call and exits 0. */
function recordingSpawn() {
  const calls = [];
  const impl = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.stderr = new PassThrough();
    setImmediate(() => child.emit('close', 0));
    return child;
  };
  return { calls, impl };
}

const URL_WITH_PASSWORD = 'postgresql://tryoutsim_app:s3cr3t@db.example:5432/tryoutsim?sslmode=require';

test('pg_dump gets the password in the environment, never in the argument list', async () => {
  const recorder = recordingSpawn();
  await pgDumpTo({ targetPath: 'archive.sql', databaseUrl: URL_WITH_PASSWORD, spawn: /** @type {any} */ (recorder.impl) });
  const [call] = recorder.calls;
  assert.equal(call.command, 'pg_dump');
  assert.equal(call.options.env.PGPASSWORD, 's3cr3t');
  assert.equal(call.args.join(' ').includes('s3cr3t'), false, 'the password is not an argument');
  assert.equal(call.args.at(-1), 'postgresql://tryoutsim_app@db.example:5432/tryoutsim?sslmode=require');
});

test('psql uses the same split, and a URL without a password adds no environment variable', async () => {
  const recorder = recordingSpawn();
  await psqlRestore({ archivePath: 'archive.sql', databaseUrl: URL_WITH_PASSWORD, spawn: /** @type {any} */ (recorder.impl) });
  assert.equal(recorder.calls[0].options.env.PGPASSWORD, 's3cr3t');
  assert.equal(recorder.calls[0].args.join(' ').includes('s3cr3t'), false);

  const plain = recordingSpawn();
  await psqlRestore({ archivePath: 'archive.sql', databaseUrl: 'postgresql://tryoutsim_app@db.example/tryoutsim', spawn: /** @type {any} */ (plain.impl) });
  assert.equal(plain.calls[0].options.env.PGPASSWORD, undefined);
  assert.equal(plain.calls[0].args.at(-1), 'postgresql://tryoutsim_app@db.example/tryoutsim');
});
