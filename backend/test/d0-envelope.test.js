/**
 * D0 self-check: the envelope, error registry and router behave as the contract
 * says, with no database involved (`node --test`).
 */

import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { AppError, ERROR_STATUS, validationError } from '../src/errors.js';
import { CONTRACT_VERSION, failure, success } from '../src/http/envelope.js';
import { createRouter } from '../src/http/router.js';
import { createHttpServer } from '../src/http/server.js';
import { FieldErrors, uniqueStringArray } from '../src/http/validation.js';

test('success envelope carries the contract version', () => {
  assert.deepEqual(success({ a: 1 }), { data: { a: 1 }, meta: { version: CONTRACT_VERSION } });
});

test('error envelope is one object with a request id', () => {
  const body = failure(new AppError('NOT_FOUND', 'gone', { resource: 'x', id: '1' }), 'rid');
  assert.deepEqual(body, {
    error: { code: 'NOT_FOUND', message: 'gone', details: { resource: 'x', id: '1' }, requestId: 'rid' },
  });
  assert.equal(body.error.details === null, false);
});

test('registry statuses match the API table', () => {
  assert.equal(ERROR_STATUS.VALIDATION_FAILED, 400);
  assert.equal(new AppError('CONFLICT', 'x', {}).status, 409);
});

test('field errors are collected, not thrown one at a time', () => {
  const errors = new FieldErrors();
  uniqueStringArray(errors, ['a', 'a'], 'ids', 20);
  errors.add('name', 'name is required.', 'required');
  assert.deepEqual(errors.throwIfAny, errors.throwIfAny);
  assert.throws(() => errors.throwIfAny(), (error) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.details.fields.length, 2);
    assert.equal(error.details.fields[0].rule, 'unique_items');
    return true;
  });
});

test('router matches a parameter and reports a method mismatch separately', () => {
  const router = createRouter();
  router.add('GET', '/sessions/:id', async ({ params }) => ({ data: params }));
  const hit = router.match('GET', '/sessions/abc');
  assert.ok(hit && 'handler' in hit);
  assert.deepEqual(hit.params, { id: 'abc' });
  const other = router.match('DELETE', '/sessions/abc');
  assert.ok(other && 'allowed' in other);
  assert.deepEqual(other.allowed, ['GET']);
  assert.equal(router.match('GET', '/sessions'), null);
});

test('server writes the envelope and a 500 for an unhandled throw', async () => {
  const router = createRouter();
  router.add('GET', '/boom', async () => { throw new Error('secret detail'); });
  router.add('GET', '/ok', async () => ({ data: { fine: true } }));
  const silent = { info: () => {}, error: () => {} };
  const server = createHttpServer({ router, logger: silent });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${port}/api/v1`;

  try {
    const ok = await fetch(`${base}/ok`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(ok.headers.get('x-frame-options'), 'DENY');
    assert.equal(ok.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
    assert.deepEqual(await ok.json(), { data: { fine: true }, meta: { version: CONTRACT_VERSION } });

    const boom = await fetch(`${base}/boom`);
    assert.equal(boom.status, 500);
    const boomBody = await boom.json();
    assert.equal(boomBody.error.code, 'INTERNAL');
    assert.doesNotMatch(boomBody.error.message, /secret detail/);

    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'NOT_FOUND');

    const wrongMethod = await fetch(`${base}/ok`, { method: 'POST', body: '{}' });
    assert.equal(wrongMethod.status, 409, 'a path known only under another method is a method refusal, not a 404');
    assert.equal((await wrongMethod.json()).error.details.reason, 'method_not_allowed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

/**
 * Send a raw HTTP request so a test can set the `Host` header, which `fetch` forbids.
 * @param {number} port
 * @param {string} path
 * @param {{method?: string, headers?: Record<string, string>, body?: string}} [options]
 * @returns {Promise<{status: number | undefined, body: any}>}
 */
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: text.length === 0 ? null : JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('server refuses a rebound Host and a state-changing request without the client header', async () => {
  const router = createRouter();
  router.add('GET', '/ok', async () => ({ data: { fine: true } }));
  router.add('POST', '/echo', async ({ body }) => ({ data: body }));
  router.add('POST', '/empty', async () => ({ data: { ok: true } }));
  const silent = { info: () => {}, error: () => {} };
  const server = createHttpServer({ router, logger: silent });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  try {
    const rebound = await raw(port, '/api/v1/ok', { headers: { host: `evil.example:${port}` } });
    assert.equal(rebound.status, 421, 'a rebound domain never reaches the handler');
    assert.equal(rebound.body.error.code, 'MISDIRECTED_REQUEST');

    const wrongPort = await raw(port, '/api/v1/ok', { headers: { host: 'localhost:1' } });
    assert.equal(wrongPort.status, 421, 'the Host port must be the port this process listens on');

    const noHeader = await raw(port, '/api/v1/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    assert.equal(noHeader.status, 400, 'a state-changing request without the client header is refused');
    assert.equal(noHeader.body.error.code, 'VALIDATION_FAILED');
    assert.equal(noHeader.body.error.details.fields[0].rule, 'client_header');

    const accepted = await raw(port, '/api/v1/echo', {
      method: 'POST',
      headers: { host: `localhost:${port}`, 'x-tryoutsim-client': '1', 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body.data, { a: 1 });

    const read = await raw(port, '/api/v1/ok', { headers: { host: `127.0.0.1:${port}` } });
    assert.equal(read.status, 200, 'a safe method needs no client header');

    const textPlain = await raw(port, '/api/v1/echo', {
      method: 'POST',
      headers: { 'x-tryoutsim-client': '1', 'content-type': 'text/plain' },
      body: '{"a":1}',
    });
    assert.equal(textPlain.status, 400, 'a bodied request must be application/json');
    assert.equal(textPlain.body.error.details.fields[0].rule, 'content_type');

    const noType = await raw(port, '/api/v1/echo', {
      method: 'POST',
      headers: { 'x-tryoutsim-client': '1' },
      body: '{"a":1}',
    });
    assert.equal(noType.status, 400, 'an untyped body is refused, not guessed');

    const charset = await raw(port, '/api/v1/echo', {
      method: 'POST',
      headers: { 'x-tryoutsim-client': '1', 'content-type': 'application/json; charset=utf-8' },
      body: '{"a":1}',
    });
    assert.equal(charset.status, 200, 'the charset parameter is allowed');
    assert.deepEqual(charset.body.data, { a: 1 });

    const empty = await raw(port, '/api/v1/empty', {
      method: 'POST',
      headers: { 'x-tryoutsim-client': '1' },
    });
    assert.equal(empty.status, 200, 'a body-less POST needs no media type');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

before(() => {});
after(() => {});
