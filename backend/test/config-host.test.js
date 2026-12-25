/**
 * Start-path guard: the process refuses to bind anything but loopback. Remote access requires a token and host
 * allowlist first (AUTHENTICATION.md §3); until then `HOST=0.0.0.0` would publish the unauthenticated API (AUD-116).
 */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { loadConfig } from '../src/config.js';

/** The two variables `loadConfig` reads that this file changes. */
const saved = new Map();

/** Set an environment variable for one test and restore every saved value afterwards. */
function setEnv(name, value) {
  if (!saved.has(name)) saved.set(name, process.env[name]);
  process.env[name] = value;
}

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
});

test('HOST defaults to loopback and accepts localhost', () => {
  setEnv('DATABASE_URL_APP', 'postgresql://app:pw@127.0.0.1:5432/tryoutsim');
  delete process.env.HOST;
  assert.equal(loadConfig().host, '127.0.0.1');
  setEnv('HOST', 'localhost');
  assert.equal(loadConfig().host, 'localhost');
});

test('HOST refuses any non-loopback bind', () => {
  setEnv('DATABASE_URL_APP', 'postgresql://app:pw@127.0.0.1:5432/tryoutsim');
  for (const host of ['0.0.0.0', '::', '192.168.1.10', 'example.com']) {
    setEnv('HOST', host);
    assert.throws(() => loadConfig(), /HOST must be 127\.0\.0\.1 or localhost/, host);
  }
});
