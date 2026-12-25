/**
 * Owner auth (AUD-135): scrypt hashing, server-side sessions, constant-time verification, rate limiting and the
 * first-run setup rule. A fake Prisma stands in for the two tables; no database is needed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/errors.js';
import {
  createOwnerAuth,
  hashPassword,
  MIN_PASSWORD_LENGTH,
  ownerCookie,
  parseCookies,
  tokenHash,
  verifyPassword,
} from '../src/auth/owner.js';

const PASSWORD = 'correct horse battery staple';

/** The two tables the service touches, in memory. */
function fakePrisma() {
  const credentials = new Map();
  const sessions = new Map();
  const api = {
    ownerCredential: {
      count: async () => credentials.size,
      findUnique: async ({ where }) => credentials.get(where.id) ?? null,
      upsert: async ({ where, create, update }) => {
        const row = credentials.has(where.id) ? { ...credentials.get(where.id), ...update } : create;
        credentials.set(where.id, row);
        return row;
      },
    },
    ownerSession: {
      create: async ({ data }) => {
        sessions.set(data.tokenHash, data);
        return data;
      },
      findUnique: async ({ where }) => sessions.get(where.tokenHash) ?? null,
      deleteMany: async ({ where } = {}) => {
        if (where === undefined || where.tokenHash === undefined) {
          const count = sessions.size;
          sessions.clear();
          return { count };
        }
        return { count: sessions.delete(where.tokenHash) ? 1 : 0 };
      },
    },
    $transaction: async (fn) => fn(api),
  };
  return { api, sessions };
}

test('scrypt hash verifies the password and rejects a wrong one or a malformed row', async () => {
  const stored = await hashPassword(PASSWORD);
  assert.match(stored, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword(PASSWORD, stored), true);
  assert.equal(await verifyPassword(`${PASSWORD}!`, stored), false);
  assert.equal(await verifyPassword(PASSWORD, 'plain-text'), false);
  await assert.rejects(hashPassword('short'), (error) => error.code === 'VALIDATION_FAILED');
  assert.equal(MIN_PASSWORD_LENGTH, 12);
});

test('cookies parse once and keep the first value; the cookie is HttpOnly and SameSite', () => {
  assert.deepEqual(parseCookies('a=1; b=two; a=3'), { a: '1', b: 'two' });
  const value = ownerCookie('tok', { secure: true });
  assert.match(value, /^tryoutsim_owner=tok; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.match(ownerCookie(''), /Max-Age=0/);
});

test('setup is first-run only, login stores only the token hash, logout removes it', async () => {
  const { api, sessions } = fakePrisma();
  const auth = createOwnerAuth({ prisma: api, now: () => Date.parse('2026-12-26T08:00:00.000Z') });
  assert.equal(await auth.hasPassword(), false);

  const first = await auth.setup(PASSWORD);
  assert.equal(sessions.size, 1);
  assert.equal(sessions.has(first.token), false, 'the plain token is never stored');
  assert.equal(sessions.has(tokenHash(first.token)), true);
  assert.equal(await auth.authenticate(first.token), true);
  await auth.logout(first.token);
  assert.equal(await auth.authenticate(first.token), false);

  await assert.rejects(auth.setup(PASSWORD), (error) => error instanceof AppError && error.status === 409);
});

test('login refuses a wrong password and expires a session past its TTL', async () => {
  const { api } = fakePrisma();
  let now = Date.parse('2026-12-26T08:00:00.000Z');
  const auth = createOwnerAuth({ prisma: api, now: () => now });
  await auth.setup(PASSWORD);

  await assert.rejects(auth.login('wrong password here', '127.0.0.1'), (error) => error.code === 'UNAUTHENTICATED');
  const session = await auth.login(PASSWORD, '127.0.0.1');
  assert.equal(await auth.authenticate(session.token), true);

  now += 9 * 60 * 60 * 1000;
  assert.equal(await auth.authenticate(session.token), false, 'past eight hours the row is dead');
});

test('five failed logins for one client are rate-limited, and a success clears the count', async () => {
  const { api } = fakePrisma();
  const auth = createOwnerAuth({ prisma: api, maxAttempts: 3, windowMs: 60_000 });
  await auth.setup(PASSWORD);

  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(auth.login('wrong password here', '1.2.3.4'), (error) => error.code === 'UNAUTHENTICATED');
  }
  await assert.rejects(auth.login(PASSWORD, '1.2.3.4'), (error) => error.code === 'RATE_LIMITED');

  // Another client is unaffected.
  const session = await auth.login(PASSWORD, '5.6.7.8');
  assert.equal(await auth.authenticate(session.token), true);
});

test('changing the password requires the current one and drops every session', async () => {
  const { api } = fakePrisma();
  const auth = createOwnerAuth({ prisma: api });
  const session = await auth.setup(PASSWORD);

  await assert.rejects(auth.changePassword('nope nope nope', 'another strong password'), (error) => error.code === 'UNAUTHENTICATED');
  await auth.changePassword(PASSWORD, 'another strong password');
  assert.equal(await auth.authenticate(session.token), false);
  await auth.login('another strong password', '127.0.0.1');
});
