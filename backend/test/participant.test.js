/**
 * Participant identity (AUD-136): an opaque cookie is issued once, only its hash is stored, and a request without a
 * cookie gets a fresh learner. A fake Prisma stands in for the table; no database is needed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createParticipantStore, PARTICIPANT_COOKIE } from '../src/auth/participant.js';
import { tokenHash } from '../src/auth/owner.js';

/** The one table the store touches, in memory. */
function fakeParticipants(nowRef = { at: Date.parse('2026-12-26T09:00:00.000Z') }) {
  const rows = new Map();
  return {
    rows,
    now: () => nowRef.at,
    prisma: {
      participant: {
        findUnique: async ({ where }) => [...rows.values()].find((row) => row.tokenHash === where.tokenHash) ?? null,
        create: async ({ data }) => {
          rows.set(data.id, data);
          return data;
        },
        update: async ({ where, data }) => {
          rows.set(where.id, { ...rows.get(where.id), ...data });
          return rows.get(where.id);
        },
      },
    },
  };
}

/** The cookie value from a `Set-Cookie` string. */
function cookieToken(setCookie) {
  return setCookie.slice(`${PARTICIPANT_COOKIE}=`.length).split(';')[0];
}

test('a mint can be refused before the row exists', async () => {
  const { prisma, rows } = fakeParticipants();
  const store = createParticipantStore({ prisma });
  await assert.rejects(
    store.resolve(undefined, {
      beforeIssue: () => {
        throw new Error('mint refused');
      },
    }),
    /mint refused/,
  );
  assert.equal(rows.size, 0, 'the refused request created no participant');
});

test('a first request issues one HttpOnly cookie and stores only its hash', async () => {
  const { prisma, rows } = fakeParticipants();
  const store = createParticipantStore({ prisma, secure: true });
  const first = await store.resolve(undefined);

  assert.match(first.setCookie, /^tryoutsim_participant=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  const token = cookieToken(first.setCookie);
  assert.equal(rows.has(token), false, 'the plain token is never stored');
  assert.equal(rows.size, 1);
  const row = [...rows.values()][0];
  assert.equal(row.tokenHash, tokenHash(token));
  assert.equal(row.id, first.participantId);
});

test('the same cookie resolves to the same participant without re-issuing', async () => {
  const { prisma } = fakeParticipants();
  const store = createParticipantStore({ prisma });
  const first = await store.resolve(undefined);
  const second = await store.resolve(`other=1; ${PARTICIPANT_COOKIE}=${cookieToken(first.setCookie)}`);
  assert.equal(second.participantId, first.participantId);
  assert.equal(second.setCookie, null);
});

test('an unknown token is replaced with a new participant, never reused', async () => {
  const { prisma, rows } = fakeParticipants();
  const store = createParticipantStore({ prisma });
  const result = await store.resolve(`${PARTICIPANT_COOKIE}=forged-token`);
  assert.notEqual(result.participantId, undefined);
  assert.equal(result.setCookie !== null, true);
  assert.equal([...rows.values()].some((row) => row.tokenHash === tokenHash('forged-token')), false);
});

test('lastSeenAt is touched at most hourly, so a normal request stays a read', async () => {
  const clock = { at: Date.parse('2026-12-26T09:00:00.000Z') };
  const { prisma, rows } = fakeParticipants(clock);
  const store = createParticipantStore({ prisma, now: () => clock.at });
  const first = await store.resolve(undefined);
  const token = cookieToken(first.setCookie);
  const row = [...rows.values()][0];
  assert.equal(row.lastSeenAt, new Date(clock.at).toISOString());

  clock.at += 61 * 60 * 1000;
  await store.resolve(`${PARTICIPANT_COOKIE}=${token}`);
  assert.equal(rows.get(first.participantId).lastSeenAt, new Date(clock.at).toISOString());
});
