/**
 * The built UI is served from the API origin (AUD-20): a page route falls back to `index.html`, an asset
 * keeps its type, a path may not escape the root, and a missing asset stays a miss so the API answers 404.
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStaticHandler } from '../src/http/static.js';

/** A throwaway dist directory: one document, one fingerprinted asset, one nested file. */
async function dist() {
  const root = await mkdtemp(join(tmpdir(), 'tryoutsim-ui-'));
  await writeFile(join(root, 'index.html'), '<!doctype html><div id=root></div>');
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets', 'index-abc123.js'), 'console.log(1)');
  return root;
}

/** A response recorder: the handler writes headers and a body, nothing else. */
function recorder() {
  return {
    statusCode: 0,
    headers: /** @type {Record<string, string>} */ ({}),
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body = Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? '');
    },
  };
}

test('a document and an asset are served with their own type and cache rule', async () => {
  const root = await dist();
  try {
    const serve = createStaticHandler({ root });

    const document = recorder();
    assert.equal(await serve({ method: 'GET' }, /** @type {any} */ (document), '/'), true);
    assert.equal(document.statusCode, 200);
    assert.equal(document.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(document.headers['cache-control'], 'no-store', 'a reload must not pin an old build');

    const asset = recorder();
    assert.equal(await serve({ method: 'GET' }, /** @type {any} */ (asset), '/assets/index-abc123.js'), true);
    assert.equal(asset.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.match(asset.headers['cache-control'], /immutable/, 'a fingerprinted asset may be cached');

    const route = recorder();
    assert.equal(await serve({ method: 'GET' }, /** @type {any} */ (route), '/ujian/123'), true);
    assert.equal(route.body, '<!doctype html><div id=root></div>', 'a client-side route reloads the document');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a miss and an escape are left to the API, and only GET/HEAD are served', async () => {
  const root = await dist();
  try {
    const serve = createStaticHandler({ root, logger: { warn: () => {} } });
    const missing = recorder();
    assert.equal(await serve({ method: 'GET' }, /** @type {any} */ (missing), '/assets/gone.js'), false, 'a missing asset is a miss');
    const post = recorder();
    assert.equal(await serve({ method: 'POST' }, /** @type {any} */ (post), '/'), false, 'a write is never served as a file');
    const escape = recorder();
    assert.equal(await serve({ method: 'GET' }, /** @type {any} */ (escape), '/../../package.json'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
