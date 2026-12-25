/**
 * The owner boundary at the HTTP edge (AUD-135): login/setup/status/logout routes, the cookie flags, and a management
 * route refusing an unauthenticated request while learner routes stay open. A fake auth service stands in for the
 * database; the policy under test is the real one.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter } from '../src/http/router.js';
import { createHttpServer } from '../src/http/server.js';
import { registerAuthRoutes } from '../src/routes/auth.js';
import { isAdminPath } from '../src/auth/access.js';
import { OWNER_COOKIE, parseCookies } from '../src/auth/owner.js';

const silent = { info: () => {}, error: () => {} };

/** The auth service surface the routes and the authorize hook use. */
function fakeAuth() {
  return {
    setup: async () => ({ token: 'setup-token', expiresAt: '2026-12-26T16:00:00.000Z' }),
    login: async (password) => {
      if (password !== 'correct horse battery staple') {
        const error = new Error('bad');
        error.code = 'UNAUTHENTICATED';
        throw error;
      }
      return { token: 'login-token', expiresAt: '2026-12-26T16:00:00.000Z' };
    },
    logout: async () => {},
    hasPassword: async () => true,
    authenticate: async (token) => token === 'owner-token',
    changePassword: async (current) => {
      if (current !== 'correct horse battery staple') {
        const error = new Error('bad');
        error.code = 'UNAUTHENTICATED';
        throw error;
      }
    },
  };
}

/** A server with auth routes, one learner route and one management route. */
async function serve({ secureCookie = false } = {}) {
  const auth = fakeAuth();
  const router = createRouter();
  registerAuthRoutes(router, { auth, secureCookie });
  router.add('GET', '/sessions/:id', async () => ({ data: { learner: true } }));
  router.add('POST', '/providers', async ({ body }) => ({ data: { management: true, body } }));
  const server = createHttpServer({
    router,
    logger: silent,
    authorize: async (req, _res, method, path) =>
      !isAdminPath(method, path) || auth.authenticate(parseCookies(req.headers.cookie)[OWNER_COOKIE] ?? null),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { base: `http://127.0.0.1:${port}/api/v1`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** One JSON request; the client header is required by the server, so every call carries it. */
async function call(base, method, path, { body, cookie } = {}) {
  const headers = { 'x-tryoutsim-client': '1' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie !== undefined) headers.cookie = cookie;
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, setCookie: response.headers.get('set-cookie'), body: await response.json() };
}

test('login sets an HttpOnly SameSite cookie and never returns the token in the body', async () => {
  const { base, close } = await serve({ secureCookie: true });
  try {
    const result = await call(base, 'POST', '/auth/login', { body: { password: 'correct horse battery staple' } });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.authenticated, true);
    assert.equal(JSON.stringify(result.body).includes('login-token'), false);
    assert.match(result.setCookie, /^tryoutsim_owner=login-token; Path=\/; HttpOnly; SameSite=Lax/);
    assert.match(result.setCookie, /; Secure$/);

    const status = await call(base, 'GET', '/auth/status', { cookie: `tryoutsim_owner=owner-token` });
    assert.deepEqual(status.body.data, { configured: true, authenticated: true });
  } finally {
    await close();
  }
});

test('a management route refuses an unauthenticated request; the learner route stays open', async () => {
  const { base, close } = await serve();
  try {
    const refused = await call(base, 'POST', '/providers', { body: { name: 'x' } });
    assert.equal(refused.status, 401);
    assert.equal(refused.body.error.code, 'UNAUTHENTICATED');

    const allowed = await call(base, 'POST', '/providers', { body: { name: 'x' }, cookie: 'tryoutsim_owner=owner-token' });
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.body.data, { management: true, body: { name: 'x' } });

    const learner = await call(base, 'GET', '/sessions/ses_1');
    assert.equal(learner.status, 200);
    assert.deepEqual(learner.body.data, { learner: true });
  } finally {
    await close();
  }
});

test('password rotation and logout are owner-only; logout clears the cookie', async () => {
  const { base, close } = await serve();
  try {
    const refused = await call(base, 'POST', '/auth/password', { body: { currentPassword: 'x', newPassword: 'y' } });
    assert.equal(refused.status, 401);

    const rotated = await call(base, 'POST', '/auth/password', {
      cookie: 'tryoutsim_owner=owner-token',
      body: { currentPassword: 'correct horse battery staple', newPassword: 'another strong password' },
    });
    assert.equal(rotated.status, 200);
    assert.match(rotated.setCookie, /Max-Age=0/);

    const out = await call(base, 'POST', '/auth/logout', { cookie: 'tryoutsim_owner=owner-token' });
    assert.equal(out.status, 200);
    assert.match(out.setCookie, /Max-Age=0/);
  } finally {
    await close();
  }
});
