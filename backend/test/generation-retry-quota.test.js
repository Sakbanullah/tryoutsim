/**
 * A retry spends the same generation allowance as a create (SEC-11): it cannot push past the five in-flight jobs, it
 * runs under the create lock, and a refused retry changes nothing.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGenerationService, JOB_QUOTA } from '../src/repositories/generation-job.js';

const silent = { info: () => {}, error: () => {} };
const NOW = Date.parse('2026-12-27T09:00:00.000Z');

/** Every Prisma model the retry path or the scheduled run touches, with the counts the quota reads overridden. */
function fakePrisma({ active, today }) {
  const writes = [];
  const empty = () => ({
    findUnique: async () => null,
    findFirst: async () => null,
    findMany: async () => [],
    count: async () => 0,
    create: async ({ data }) => data,
    createMany: async () => ({ count: 0 }),
    update: async () => ({}),
    updateMany: async () => ({ count: 0 }),
    deleteMany: async () => ({ count: 0 }),
  });
  const client = {
    writes,
    generationJob: {
      ...empty(),
      findUnique: async ({ where }) => (where.id === 'job-1' ? { id: 'job-1', status: 'failed', workflowVersion: 'reviewed_v1', providerId: 'p-1', taskModel: 'm-1', difficultyPlanJson: JSON.stringify({ difficulty: 'medium' }), competencyIdsJson: JSON.stringify(['TWK.PILAR_NEGARA']), count: 1, partial: 1 } : null),
      count: async ({ where }) => (where.status?.in === undefined ? today : active),
      findFirst: async () => null,
    },
    provider: { ...empty(), findUnique: async () => ({ id: 'p-1', testedAt: '2026-12-26T00:00:00.000Z', defaultModel: 'm-1' }) },
    generationAttempt: { ...empty(), findMany: async () => [] },
    $executeRawUnsafe: async (sql, id, ...values) => {
      writes.push({ sql, id, values });
      return 1;
    },
    $transaction: async (work) => work(client),
  };
  return client;
}

test('a retry is refused once five jobs are queued or running, and nothing is written', async () => {
  const prisma = fakePrisma({ active: JOB_QUOTA.MAX_ACTIVE, today: 0 });
  const service = createGenerationService({ prisma: /** @type {any} */ (prisma), seams: {}, loadRouting: async () => null, logger: silent });
  await assert.rejects(service.retryJob('job-1'), (error) => {
    assert.equal(error.code, 'RATE_LIMITED');
    assert.equal(error.details.reason, 'active_job_limit');
    return true;
  });
  assert.deepEqual(prisma.writes, [], 'no status change reached the database');
});

test('a retry under the allowance re-queues the job', async () => {
  const prisma = fakePrisma({ active: JOB_QUOTA.MAX_ACTIVE - 1, today: 0 });
  const service = createGenerationService({ prisma: /** @type {any} */ (prisma), seams: {}, loadRouting: async () => null, logger: silent });
  const result = await service.retryJob('job-1');
  assert.equal(result.status, 'queued');
  assert.equal(prisma.writes.length, 1);
  assert.match(prisma.writes[0].sql, /"status" = \$2/);
  assert.equal(prisma.writes[0].values[0], 'queued');
});
