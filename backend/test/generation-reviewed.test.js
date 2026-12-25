/**
 * Reviewed (`reviewed_v1`) generation runner self-check: the event-driven slot
 * machine, the two-call reviewer gate, the final duplicate check, the
 * transactional store and resume-from-events.
 *
 * Nothing here touches PostgreSQL or a provider: a fake Prisma holds the rows and
 * a fake transport answers the generator, solver and auditor calls.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGenerationService } from '../src/repositories/generation-job.js';
import { toReviewedJobReport } from '../src/domain/generation.js';
import { planSlots } from '../src/domain/generation-pipeline.js';

const silent = { info: () => {}, error: () => {} };
const PROVIDER = { id: 'p1', defaultModel: 'm1', testedAt: '2026-01-01T00:00:00.000Z', capabilityFlagsJson: '{}' };
const ROUTING = { default: { providerId: 'p1', modelId: 'm1' } };

/** A Prisma-shaped in-memory client for the tables the reviewed runner touches. */
function fakePrisma() {
  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** @type {any[]} */
  const attempts = [];
  /** @type {Set<string>} */
  const notifications = new Set();

  const client = {
    provider: {
      findMany: async () => [{ id: PROVIDER.id }],
      findUnique: async () => PROVIDER,
    },
    generationJob: {
      create: async ({ data }) => {
        jobs.set(data.id, { workflowVersion: 'legacy', difficultyPlanJson: null, ...data });
        return data;
      },
      findUnique: async ({ where }) => (jobs.has(where.id) ? { ...jobs.get(where.id), batches: [] } : null),
      findMany: async () => [...jobs.values()].map((job) => ({ ...job })),
      // The quota reads (AUD-14): status membership and a `createdAt` lower bound, which is all `assertJobQuota` asks.
      count: async ({ where = {} } = {}) => [...jobs.values()].filter((job) => {
        if (where.status?.in !== undefined && !where.status.in.includes(job.status)) return false;
        if (where.createdAt?.gte !== undefined && !(job.createdAt >= where.createdAt.gte)) return false;
        return true;
      }).length,
      findFirst: async ({ where = {} } = {}) => [...jobs.values()]
        .filter((job) => where.createdAt?.gte === undefined || job.createdAt >= where.createdAt.gte)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0] ?? null,
      update: async ({ where, data }) => {
        const row = { ...jobs.get(where.id), ...data };
        jobs.set(where.id, row);
        return row;
      },
    },
    generationBatch: {
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
    },
    generationAttempt: {
      create: async ({ data }) => {
        attempts.push({ ...data });
        return data;
      },
      findUnique: async ({ where }) => {
        const key = where.jobId_slotIndex_attemptNo_kind;
        return attempts.find((row) => row.jobId === key.jobId && row.slotIndex === key.slotIndex
          && row.attemptNo === key.attemptNo && row.kind === key.kind) ?? null;
      },
      findMany: async ({ where }) => attempts.filter((row) => row.jobId === where.jobId).map((row) => ({ ...row })),
    },
    notification: {
      upsert: async ({ create }) => {
        notifications.add(`${create.type}:${create.entityId}`);
        return create;
      },
    },
    // `lockedJobUpdate` takes a row lock and writes the columns of an `UPDATE … SET` with bound parameters.
    $executeRawUnsafe: async (sql, jobId, ...values) => {
      const row = jobs.get(jobId);
      if (row === undefined) return 0;
      const columns = [...sql.matchAll(/"(\w+)" = \$/g)].map((match) => match[1]);
      const next = { ...row };
      columns.forEach((column, index) => { next[column] = values[index]; });
      jobs.set(jobId, next);
      return 1;
    },
    $transaction: async (work) => work(client),
  };
  return { client, jobs, attempts, notifications };
}

/**
 * A fake transport that answers by prompt kind. `script` is a queue of generator
 * candidates; each solver verdict follows its candidate, and so does its audit.
 * @param {{candidates: any[], audits: string[], auditIssues?: any[][], solvers?: any[], bands?: string[], errors?: boolean[], prompts?: string[]}} script
 */
function fakeTransport(script) {
  let generated = 0;
  let reviewed = 0;
  return {
    chat: async ({ messages }) => {
      const prompt = messages[1].content;
      if (prompt.startsWith('Buat')) {
        const index = generated;
        generated += 1;
        script.prompts?.push(prompt);
        if (script.errors?.[index] === true) throw new Error('provider unavailable');
        const candidate = script.candidates[index];
        return { content: typeof candidate === 'string' ? candidate : JSON.stringify({ questions: [candidate] }) };
      }
      if (prompt.includes('Selesaikan soal latihan berikut')) {
        const index = reviewed;
        reviewed += 1;
        if (script.solvers?.[index] !== undefined) return { content: JSON.stringify(script.solvers[index]) };
        const band = script.bands?.[index] ?? 'easy';
        const score = band === 'easy' ? 0 : band === 'medium' ? 1 : 2;
        return { content: JSON.stringify({ selectedOption: 'A', k1: { score }, k2: { score }, k3: { score }, reasoning: 'r' }) };
      }
      // The auditor.
      const index = reviewed - 1;
      return {
        content: JSON.stringify({
          decision: script.audits[index] ?? 'PASS',
          issues: script.auditIssues?.[index] ?? [],
          instructions: [],
        }),
      };
    },
  };
}

/** A candidate shaped for the prompts and the store seams. */
function candidate(marker, difficulty = 'easy') {
  return {
    stem: `Soal ${marker}: berapakah hasil penjumlahan?`,
    options: ['A', 'B', 'C', 'D', 'E'].map((key, index) => ({ key, text: `opsi ${key} ${marker} ${index}` })),
    answerKey: { optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5 },
    optionRationale: Object.fromEntries(
      ['A', 'B', 'C', 'D', 'E'].map((key) => [key, `alasan ${key} ${marker}`]),
    ),
    needsVisual: false,
    difficultyAiInitial: difficulty,
  };
}

/**
 * Build the service over the fake client. `prepare` and `store` record every call
 * so a test can assert a candidate is never stored before the reviewer passed.
 */
function service(fake, script, overrides = {}) {
  const calls = [];
  const seams = {
    readKey: async () => null,
    transportFor: () => fakeTransport(script),
    loadCompetency: async (id) => ({ competencyId: id, test: 'TWK', label: 'label', goal: 'goal' }),
    findQuestionBriefs: async (ids) => {
      calls.push({ seam: 'brief', ids });
      return new Map(ids.map((id) => [id, { questionId: id, stem: 's', lifecycle: 'active' }]));
    },
    prepareDraft: async (_prisma, input) => {
      calls.push({ seam: 'prepare', input });
      return overrides.prepare ? overrides.prepare(input) : { ok: true, duplicate: false, checks: [] };
    },
    storeDraft: async (tx, input) => {
      calls.push({ seam: 'store', input });
      const result = overrides.store ? overrides.store(tx, input) : { ok: true, questionId: `q-${input.slotIndex}`, checks: [] };
      if (result.ok) {
        await tx.generationAttempt.create({
          data: {
            id: `store-${input.slotIndex}-${input.attemptNo}`, jobId: input.jobId, slotIndex: input.slotIndex,
            attemptNo: input.attemptNo, kind: 'stored', agent: input.agent, competencyId: input.competencyId,
            difficulty: input.difficulty, decision: 'pass', questionId: result.questionId,
            replacesSlotIndex: input.replacesSlotIndex, createdAt: '2026-01-01T00:00:00.000Z',
          },
        });
      }
      return result;
    },
  };
  const generation = createGenerationService({
    prisma: fake.client,
    seams,
    logger: silent,
    loadRouting: async () => ROUTING,
  });
  return { generation, calls, seams };
}

/** Wait until a job reaches a terminal status, or fail the test. */
async function settle(fake, jobId) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const job = fake.jobs.get(jobId);
    if (job !== undefined && (job.status === 'completed' || job.status === 'failed')) return job;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`job ${jobId} did not settle`);
}

const kindOf = (fake, jobId) => fake.attempts.filter((row) => row.jobId === jobId).map((row) => row.kind);

test('pure report: counts come from the event log, one slot view per planned slot', () => {
  const job = { id: 'j1', status: 'completed', count: 2, workflowVersion: 'reviewed_v1' };
  const slots = planSlots({ competencyIds: ['c1', 'c2'], count: 2, difficulty: 'easy' });
  const events = [
    { slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A', competencyId: 'c1', difficulty: 'easy', candidateJson: '{}' },
    { slotIndex: 0, attemptNo: 1, kind: 'reviewed', agent: 'A', competencyId: 'c1', difficulty: 'easy', decision: 'reject', reviewJson: '{"instructions":["fix it"]}' },
    { slotIndex: 0, attemptNo: 2, kind: 'generated', agent: 'A', competencyId: 'c1', difficulty: 'easy', candidateJson: '{}' },
    { slotIndex: 0, attemptNo: 2, kind: 'reviewed', agent: 'A', competencyId: 'c1', difficulty: 'easy', decision: 'pass', reviewJson: '{}' },
    { slotIndex: 0, attemptNo: 2, kind: 'stored', agent: 'A', competencyId: 'c1', difficulty: 'easy', questionId: 'q0' },
    { slotIndex: 1, attemptNo: 1, kind: 'failed', agent: 'B', competencyId: 'c2', difficulty: 'easy', failureCategory: 'malformed_json' },
  ];
  const report = toReviewedJobReport(job, slots, events);
  assert.equal(report.created, 2);
  assert.equal(report.approved, 1);
  assert.equal(report.produced, 1);
  assert.equal(report.rejected, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.unparsed, 1);
  assert.equal(report.regenerationAttempts, 1);
  assert.equal(report.partial, true);
  assert.deepEqual(report.failureCategories, { malformed_json: 1 });
  assert.deepEqual(report.byAgent, { A: 1 });
  assert.deepEqual(report.byCompetency, { c1: 1 });
  assert.deepEqual(report.byDifficulty, { easy: 1 });
  assert.deepEqual(report.slots.map((slot) => [slot.slotIndex, slot.status, slot.attempts, slot.questionId]), [
    [0, 'stored', 2, 'q0'],
    [1, 'rejected', 1, null],
  ]);
  assert.equal(report.slots[0].lastDecision, 'pass');
  assert.equal(report.slots[1].lastDecision, null);
  assert.equal(JSON.stringify(report).toLowerCase().includes('candidatejson'), false, 'the report never returns the candidate');
});

test('quota: five jobs in flight refuse a sixth, and a full day refuses another start', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, { candidates: [], audits: [] });
  const now = new Date().toISOString();
  for (let i = 0; i < 5; i += 1) fake.jobs.set(`busy-${i}`, { id: `busy-${i}`, status: 'queued', createdAt: now });

  await assert.rejects(generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' }), (error) => {
    assert.equal(error.code, 'RATE_LIMITED');
    assert.equal(error.status, 429);
    assert.equal(error.details.reason, 'active_job_limit');
    return true;
  });

  // Terminal jobs free the in-flight slots but still count against the rolling day.
  const dailyFake = fakePrisma();
  for (let i = 0; i < 40; i += 1) dailyFake.jobs.set(`done-${i}`, { id: `done-${i}`, status: 'completed', createdAt: now });
  const { generation: daily } = service(dailyFake, { candidates: [], audits: [] });
  await assert.rejects(daily.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' }), (error) => {
    assert.equal(error.code, 'RATE_LIMITED');
    assert.equal(error.details.reason, 'daily_job_limit');
    assert.ok(error.details.retryAfterMs > 0);
    return true;
  });
});

test('PASS: generate, review, technical check, store — in that order', async () => {
  const fake = fakePrisma();
  const { generation, calls } = service(fake, { candidates: [candidate('satu')], audits: ['PASS'] });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const created = fake.jobs.get(jobId);
  assert.equal(created.workflowVersion, 'reviewed_v1');
  assert.deepEqual(JSON.parse(created.difficultyPlanJson), { difficulty: 'easy' });
  assert.equal(created.promptVersion, 'question.twk_2026@4');
  const job = await settle(fake, jobId);
  assert.equal(job.status, 'completed');
  assert.deepEqual(kindOf(fake, jobId), ['generated', 'reviewed', 'stored']);
  assert.equal(calls[0].seam, 'prepare');
  assert.equal(calls[0].input.difficulty, 'easy', 'the planned difficulty, never the generator claim');
  assert.deepEqual(fake.attempts.at(-1).questionId, 'q-0');
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 1);
  assert.equal(report.requested, 1);
  assert.equal(report.partial, false);
  assert.equal(report.slots[0].status, 'stored');
  assert.equal(calls.filter((call) => call.seam === 'brief').length, 1, 'the stored questions are read in one call (AUD-28)');
  assert.deepEqual(calls.find((call) => call.seam === 'brief').ids, ['q-0']);
});

test('a reviewer REJECT regenerates, and only the second candidate is stored', async () => {
  const fake = fakePrisma();
  const { generation, calls } = service(fake, {
    candidates: [candidate('satu'), candidate('dua')],
    audits: ['REJECT', 'PASS'],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  assert.deepEqual(kindOf(fake, jobId), ['generated', 'reviewed', 'generated', 'reviewed', 'stored']);
  assert.equal(calls.filter((call) => call.seam === 'store').length, 1);
  assert.equal(fake.attempts.find((row) => row.kind === 'reviewed').decision, 'reject');
  const report = await generation.getReport(jobId);
  assert.equal(report.regenerationAttempts, 1);
  assert.equal(report.produced, 1);
  assert.equal(report.rejected, 1);
});

test('a PASS verdict that still records an issue is refused', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, {
    candidates: [candidate('satu'), candidate('dua')],
    audits: ['PASS', 'PASS'],
    auditIssues: [[{ category: 'answer_key', detail: 'dua opsi benar' }], []],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  const reviewed = fake.attempts.filter((row) => row.kind === 'reviewed');
  assert.deepEqual(reviewed.map((row) => row.decision), ['reject', 'pass']);
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 1);
});

test('a solver that does not answer is a failed attempt, not a PASS', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, {
    candidates: [candidate('satu'), candidate('dua')],
    solvers: [{ k1: { score: 0 }, k2: { score: 0 }, k3: { score: 0 }, reasoning: 'r' }],
    audits: ['PASS'],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  assert.deepEqual(kindOf(fake, jobId), ['generated', 'failed', 'generated', 'reviewed', 'stored']);
  assert.equal(fake.attempts.find((row) => row.kind === 'failed').failureCategory, 'malformed_json');
});

test('regeneration receives the refused candidate, not just its feedback', async () => {
  const prompts = [];
  const fake = fakePrisma();
  const first = candidate('satu');
  const { generation } = service(fake, {
    candidates: [first, candidate('dua')],
    audits: ['REJECT', 'PASS'],
    prompts,
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /KONTEKS PERBAIKAN/);
  assert.ok(prompts[1].includes(first.stem), 'the second attempt sees the scene it must replace');
});

test('a malformed candidate from the other agent cannot wedge the duplicate check', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, { candidates: [candidate('clean')], audits: ['PASS'] });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  fake.attempts.push({
    id: 'malformed', jobId, slotIndex: 1, attemptNo: 1, kind: 'generated', agent: 'B',
    competencyId: 'c1', difficulty: 'easy', candidateJson: '{"stem":null}', createdAt: '2026-01-01T00:00:00.000Z',
  });
  await settle(fake, jobId);
  const job = fake.jobs.get(jobId);
  assert.equal(job.status, 'completed');
  assert.equal(fake.attempts.filter((row) => row.kind === 'stored').length, 1);
});

test('reviewer band mismatch is a reject even when the audit says PASS', async () => {
  const fake = fakePrisma();
  // Target easy, but the solver scores 3+ (medium): the main process recomputes and refuses.
  const { generation } = service(fake, {
    candidates: [candidate('satu'), candidate('dua')],
    audits: ['PASS', 'PASS'],
    bands: ['medium', 'easy'],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  const reviewed = fake.attempts.filter((row) => row.kind === 'reviewed');
  assert.deepEqual(reviewed.map((row) => row.decision), ['reject', 'pass']);
  assert.match(reviewed[0].reviewJson, /"band":"medium"/);
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 1);
});

test('four failures exhaust the slot; the replacement gets its own four attempts', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, {
    candidates: [candidate('a'), candidate('b'), candidate('c'), candidate('d')],
    audits: ['REJECT', 'REJECT', 'REJECT', 'REJECT'],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const job = await settle(fake, jobId);
  assert.equal(job.status, 'failed');
  const original = fake.attempts.filter((row) => row.slotIndex === 0);
  assert.equal(original.filter((row) => row.kind === 'generated').length, 4);
  const replacement = fake.attempts.filter((row) => row.slotIndex === 1);
  assert.ok(replacement.length > 0, 'the exhausted original is replaced once');
  assert.equal(replacement[0].replacesSlotIndex, 0);
  assert.equal(replacement[0].agent, 'A');
  assert.equal(replacement[0].difficulty, 'easy');
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 0);
  assert.equal(report.partial, false);
  assert.equal(report.slots.length, 2);
  assert.equal(report.slots[0].status, 'exhausted');
});

test('a replacement that passes restores the requested count', async () => {
  const fake = fakePrisma();
  // The first four attempts fail at the transport; the replacement's first attempt passes.
  const { generation } = service(fake, {
    // Each failed call still consumes a candidate slot; the replacement's attempt answers the fifth.
    candidates: [candidate('x'), candidate('y'), candidate('z'), candidate('w'), candidate('fresh')],
    audits: ['PASS'],
    errors: [true, true, true, true],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const job = await settle(fake, jobId);
  assert.equal(job.status, 'completed');
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 1);
  assert.equal(report.failed, 4);
  assert.deepEqual(report.failureCategories, { provider_error: 4 });
  assert.equal(report.regenerationAttempts, 0, 'the replacement first attempt is not a regeneration');
});

test('technical rejection and duplicate are distinct events, and nothing is stored', async () => {
  const fake = fakePrisma();
  const seen = [];
  const { generation } = service(fake, {
    candidates: [candidate('one'), candidate('two'), candidate('three'), candidate('four'), candidate('five')],
    audits: ['PASS', 'PASS', 'PASS', 'PASS', 'PASS'],
  }, {
    prepare: (input) => {
      seen.push(input.question.stem);
      if (input.question.stem.includes('one')) return { ok: false, duplicate: false, checks: [{ id: 'V-02', passed: false }] };
      if (input.question.stem.includes('two')) return { ok: false, duplicate: true, checks: [{ id: 'V-08', passed: false }] };
      return { ok: true, duplicate: false, checks: [] };
    },
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  assert.deepEqual(kindOf(fake, jobId).filter((kind) => kind !== 'generated' && kind !== 'reviewed'),
    ['technical_reject', 'duplicate', 'stored']);
  assert.equal(seen.length, 3, 'each approved candidate is technically checked once');
});

test('the final cross-agent duplicate check refuses a scene another agent produced', async () => {
  const fake = fakePrisma();
  const same = candidate('same');
  // Slot 0 (agent A) and slot 1 (agent B) both receive the same scene, then slot 1 regenerates.
  const { generation } = service(fake, {
    candidates: [same, same, candidate('fresh')],
    audits: ['PASS', 'PASS', 'PASS'],
  });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 2, difficulty: 'easy' });
  await settle(fake, jobId);
  const duplicate = fake.attempts.find((row) => row.kind === 'duplicate');
  assert.ok(duplicate !== undefined, 'the second agent candidate is refused before storage');
  assert.equal(duplicate.agent, 'B');
  assert.match(duplicate.reviewJson, /cross_agent/);
  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 2);
  assert.equal(report.rejected, 1);
});

test('a candidate is never stored before its review passed', async () => {
  const fake = fakePrisma();
  const { generation, calls } = service(fake, { candidates: [candidate('one')], audits: ['PASS'] });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  assert.deepEqual(calls.map((call) => call.seam), ['prepare', 'store']);
  const reviewedAt = fake.attempts.findIndex((row) => row.kind === 'reviewed');
  const storedAt = fake.attempts.findIndex((row) => row.kind === 'stored');
  assert.ok(reviewedAt < storedAt);
});

test('resume: a persisted generated candidate is reviewed, not regenerated', async () => {
  const fake = fakePrisma();
  fake.jobs.set('j-resume', {
    id: 'j-resume', competencyIdsJson: '["c1"]', count: 1, status: 'running', providerId: 'p1',
    taskModel: 'm1', promptVersion: 'question.twk_2026@3', producedCount: 0, quarantinedCount: 0, partial: 0,
    difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
  });
  fake.attempts.push({
    id: 'seed-1', jobId: 'j-resume', slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A',
    competencyId: 'c1', difficulty: 'easy', candidateJson: JSON.stringify(candidate('seeded')),
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const { generation } = service(fake, { candidates: [], audits: ['PASS'] });
  await generation.runJob('j-resume');
  assert.deepEqual(kindOf(fake, 'j-resume'), ['generated', 'reviewed', 'stored']);
  const report = await generation.getReport('j-resume');
  assert.equal(report.produced, 1);
  assert.equal(report.slots[0].attempts, 1);
});

test('resume: a persisted PASS is finalized without a second review', async () => {
  const fake = fakePrisma();
  fake.jobs.set('j-pass', {
    id: 'j-pass', competencyIdsJson: '["c1"]', count: 1, status: 'interrupted', providerId: 'p1',
    taskModel: 'm1', promptVersion: 'question.twk_2026@3', producedCount: 0, quarantinedCount: 0, partial: 0,
    difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
  });
  fake.attempts.push(
    {
      id: 'seed-1', jobId: 'j-pass', slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A',
      competencyId: 'c1', difficulty: 'easy', candidateJson: JSON.stringify(candidate('seeded')),
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'seed-2', jobId: 'j-pass', slotIndex: 0, attemptNo: 1, kind: 'reviewed', agent: 'A',
      competencyId: 'c1', difficulty: 'easy', decision: 'pass', reviewJson: '{"band":{"total":0,"band":"easy"}}',
      createdAt: '2026-01-01T00:00:01.000Z',
    },
  );
  const { generation } = service(fake, { candidates: [], audits: [] });
  await generation.runJob('j-pass');
  assert.deepEqual(kindOf(fake, 'j-pass'), ['generated', 'reviewed', 'stored']);
  assert.equal(fake.jobs.get('j-pass').status, 'completed');
});

test('retry resumes only unfinished reviewed work; a finished one is 409 not_retryable', async () => {
  const fake = fakePrisma();
  fake.jobs.set('j-done', {
    id: 'j-done', competencyIdsJson: '["c1"]', count: 1, status: 'completed', providerId: 'p1',
    taskModel: 'm1', promptVersion: 'q@3', producedCount: 1, quarantinedCount: 0, partial: 0,
    difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
  });
  fake.attempts.push(
    { id: 's1', jobId: 'j-done', slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A', competencyId: 'c1', difficulty: 'easy', candidateJson: '{}' },
    { id: 's2', jobId: 'j-done', slotIndex: 0, attemptNo: 1, kind: 'reviewed', agent: 'A', competencyId: 'c1', difficulty: 'easy', decision: 'pass' },
    { id: 's3', jobId: 'j-done', slotIndex: 0, attemptNo: 1, kind: 'stored', agent: 'A', competencyId: 'c1', difficulty: 'easy', questionId: 'q0' },
  );
  const { generation } = service(fake, { candidates: [], audits: [] });
  await assert.rejects(generation.retryJob('j-done'), (error) => error.code === 'CONFLICT' && error.details?.reason === 'not_retryable');

  // A job whose run was cut short has a generated candidate waiting: retry queues it and the runner resumes.
  fake.jobs.set('j-cut', {
    id: 'j-cut', competencyIdsJson: '["c1"]', count: 1, status: 'running', providerId: 'p1',
    taskModel: 'm1', promptVersion: 'q@3', producedCount: 0, quarantinedCount: 0, partial: 0,
    difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
  });
  fake.attempts.push({
    id: 'c1', jobId: 'j-cut', slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A',
    competencyId: 'c1', difficulty: 'easy', candidateJson: JSON.stringify(candidate('cut')),
  });
  const resumed = service(fake, { candidates: [], audits: ['PASS'] });
  const result = await resumed.generation.retryJob('j-cut');
  assert.deepEqual(result, { jobId: 'j-cut', status: 'queued' });
  for (let attempt = 0; attempt < 200 && fake.jobs.get('j-cut').status !== 'completed'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(fake.jobs.get('j-cut').status, 'completed');
});

test('the attempt log is scrubbed and bounded', async () => {
  const fake = fakePrisma();
  const { generation } = service(fake, { candidates: [candidate('satu')], audits: ['PASS'] });
  const { jobId } = await generation.createJob({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  await settle(fake, jobId);
  const attempts = await generation.getAttempts(jobId);
  assert.deepEqual(attempts.map((row) => row.kind), ['generated', 'reviewed', 'stored']);
  const text = JSON.stringify(attempts).toLowerCase();
  for (const banned of ['candidatejson', 'rawresponseref', 'solverrawref', 'auditorrawref']) {
    assert.equal(text.includes(banned), false, `the attempt log leaks ${banned}`);
  }
  assert.deepEqual(await generation.getAttempts(jobId, 1), [attempts.at(-1)]);
});
