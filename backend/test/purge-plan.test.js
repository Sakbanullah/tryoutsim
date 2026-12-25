/**
 * The operational-data purge (PURGE_SPEC §4): the phase order and scope rules, without a database.
 *
 * The ordering is the safety property. A phase may only run after every foreign key that points at its rows is gone,
 * so these tests pin the order and the scopes rather than the SQL: `answer_sheet` references both `session` and
 * `question`, and `session.packageId` references `package`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPurgeService, liveJobProbe } from '../src/repositories/purge.js';
import { PURGE_CONFIRMATION, registerPurgeRoutes } from '../src/routes/purge.js';
import { createRouter } from '../src/http/router.js';

/** A service whose phases are never executed here; `pool` is only read by `count`, which these tests do not call. */
const service = createPurgeService({ pool: /** @type {any} */ ({ query: async () => ({ rows: [] }) }) });

test('a fresh start removes jobs, then sessions, then questions, then packages (FK order)', () => {
  assert.deepEqual(service.plan({ scope: 'all', targetIds: null }), [
    'generation_jobs',
    'sessions',
    'participants',
    'questions',
    'packages',
  ]);
});

test('a question purge removes the answering sessions before the questions, never a package', () => {
  // `sessions` first: `answer_sheet.questionId` is RESTRICT and the session delete removes the sheets. The package
  // a deleted question was used by is not deleted with it: a package is a user record, not question data.
  assert.deepEqual(service.plan({ scope: 'question', targetIds: ['q-1'] }), ['generation_jobs', 'sessions', 'questions']);
});

test('a package purge does not touch the bank: packages and their sessions only', () => {
  assert.deepEqual(service.plan({ scope: 'package', targetIds: ['pkg-1'] }), ['generation_jobs', 'sessions', 'packages']);
});

test('a job purge touches jobs only: a job does not own a question or a package', () => {
  assert.deepEqual(service.plan({ scope: 'job', targetIds: ['job-1'] }), ['generation_jobs']);
});

test('the plan never names a configuration phase: exam configs, providers, routing and taxonomy stay', () => {
  for (const scope of /** @type {const} */ (['all', 'package', 'question', 'job'])) {
    const phases = service.plan({ scope, targetIds: null });
    for (const phase of phases) {
      assert.ok(['generation_jobs', 'questions', 'sessions', 'packages', 'participants'].includes(phase), `${scope} plans an unknown phase ${phase}`);
    }
  }
});

test('the live-job probe only answers true for a job this process holds', () => {
  const probe = liveJobProbe({ active: new Set(['job-live']) });
  assert.equal(probe('job-live'), true);
  assert.equal(probe('job-other'), false);
  assert.equal(probe(null), false);
  assert.equal(liveJobProbe(null)('job-live'), false);
  assert.equal(liveJobProbe({})('job-live'), false);
});

test('the fresh-start route refuses any confirmation other than the documented phrase', async () => {
  const router = createRouter();
  registerPurgeRoutes(router, { pool: /** @type {any} */ ({ query: async () => ({ rows: [{ n: 0 }] }) }) });
  const route = router.match('POST', '/purge');
  assert.ok(route, 'the purge route is registered');
  await assert.rejects(
    /** @type {any} */ (route).handler({ body: { confirm: 'ya' }, params: {}, query: new URLSearchParams() }),
    (error) => {
      assert.equal(error.code, 'VALIDATION_FAILED');
      assert.equal(error.details.fields[0].path, 'confirm');
      return true;
    },
  );
  assert.equal(PURGE_CONFIRMATION, 'HAPUS SEMUA DATA OPERASIONAL');
});

test('a scoped purge checks every id before its first mutation (a refused request changes nothing)', async () => {
  // The pool is a recording double: the phase code must throw before it issues a single DELETE.
  const issued = [];
  const pool = /** @type {any} */ ({
    connect: async () => ({
      query: async (sql) => {
        issued.push(String(sql).replace(/\s+/g, ' ').slice(0, 60));
        // Both "does the row exist" reads come back empty, so every scoped phase must refuse.
        if (/^SELECT id FROM "(\w+)" WHERE/.test(String(sql)) || /^SELECT .* AS id FROM/.test(String(sql))) return { rows: [] };
        if (/^SELECT id FROM/.test(String(sql))) return { rows: [] };
        return { rows: [{ n: 0 }], rowCount: 0 };
      },
      release: () => {},
    }),
  });
  const scoped = createPurgeService({ pool, logger: { info() {}, error() {} } });
  for (const [scope, ids] of [['question', ['q-nope']], ['package', ['pkg-nope']], ['job', ['job-nope']]]) {
    issued.length = 0;
    await assert.rejects(scoped.purge({ scope, targetIds: ids, allowTriggerBypass: true }), (error) => error.code === 'NOT_FOUND');
    assert.equal(issued.some((sql) => sql.startsWith('DELETE')), false, `${scope}: nothing may be deleted`);
    assert.equal(issued.some((sql) => sql.startsWith('ALTER')), false, `${scope}: no guard may be suspended`);
  }
});
