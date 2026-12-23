/**
 * `specialist_v1` experiment self-check: three test-specialised generator
 * prompts, one central judge, deterministic validation before any judge call,
 * regeneration with judge feedback, and resume-from-events.
 *
 * No PostgreSQL and no provider: a fake Prisma holds the rows and a fake
 * transport answers the generator, blind solver and central judge calls.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGenerationService } from '../src/repositories/generation-job.js';
import { judgeVerdict } from '../src/domain/generation-pipeline.js';
import { buildSpecialistMessages } from '../src/prompts/specialist.v1.js';
import { buildCentralJudgeMessages } from '../src/prompts/central-judge.v1.js';

const silent = { info: () => {}, error: () => {} };
const PROVIDER = { id: 'p1', defaultModel: 'm1', testedAt: '2026-01-01T00:00:00.000Z', capabilityFlagsJson: '{}' };
const ROUTING = { default: { providerId: 'p1', modelId: 'm1' } };
const CHECKS = {
  answer_key: 'pass',
  explanation: 'pass',
  options: 'pass',
  competency: 'pass',
  difficulty: 'pass',
  language: 'pass',
  visual: 'not_applicable',
};
const SOLVER = {
  selectedOption: 'A',
  tkpRanking: null,
  reasoning: 'penjumlahan dua bilangan',
  k1: { score: 1, reason: 'dua langkah' },
  k2: { score: 1, reason: 'satu terjemahan' },
  k3: { score: 1, reason: 'pengecoh masuk akal' },
};

/** A Prisma-shaped in-memory client for the tables the event-log runner touches. */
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
    // `lockedJobUpdate` takes the same row lock as the purge and writes with bound parameters.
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
 * Fake transport: a specialist generator prompt carries its `KEKHUSUSAN <TEST>`
 * doctrine, the blind solver starts with `Anda peninjau independen`, and the
 * central judge carries `Quality Judge pusat`.
 * @param {{candidates: any[], verdicts?: object[], solvers?: object[], generatorPrompts?: string[]}} script
 */
function fakeTransport(script) {
  const counts = { generated: 0, solved: 0, judged: 0 };
  return {
    counts,
    chat: async ({ messages }) => {
      const prompt = messages[1].content;
      if (prompt.includes('KEKHUSUSAN TWK') || prompt.includes('KEKHUSUSAN TIU') || prompt.includes('KEKHUSUSAN TKP')) {
        const candidate = script.candidates[counts.generated];
        counts.generated += 1;
        script.generatorPrompts?.push(prompt);
        const content = JSON.stringify({ questions: [candidate] });
        return { content, finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } };
      }
      if (prompt.startsWith('Anda peninjau independen')) {
        const solver = script.solvers?.[counts.solved] ?? SOLVER;
        counts.solved += 1;
        return {
          content: JSON.stringify(solver),
          finishReason: 'stop',
          usage: { prompt_tokens: 11, completion_tokens: 21, total_tokens: 32 },
        };
      }
      const verdict = script.verdicts?.[counts.judged] ?? { decision: 'PASS', checks: CHECKS, issues: [], instructions: [] };
      counts.judged += 1;
      return {
        content: JSON.stringify(verdict),
        finishReason: 'stop',
        usage: { prompt_tokens: 12, completion_tokens: 22, total_tokens: 34 },
      };
    },
  };
}

/** A v4-shaped TWK candidate; the store seams accept it. */
function candidate(marker) {
  return {
    stem: `Soal ${marker}: berapakah hasil penjumlahan dua bilangan?`,
    options: ['A', 'B', 'C', 'D', 'E'].map((key, index) => ({ key, text: `opsi ${key} ${marker} ${index}` })),
    answerKey: { optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5 },
    optionRationale: Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((key) => [key, `alasan ${key} ${marker}`])),
    needsVisual: false,
  };
}

function service(fake, script, overrides = {}) {
  /** @type {{seam: string, input: any}[]} */
  const calls = [];
  const seams = {
    readKey: async () => null,
    transportFor: () => fakeTransport(script),
    loadCompetency: async (id) => ({ competencyId: id, test: 'TWK', label: 'label', goal: 'goal' }),
    findQuestionBrief: async (id) => ({ questionId: id, stem: 's', lifecycle: 'active' }),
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
  const generation = createGenerationService({ prisma: fake.client, seams, logger: silent, loadRouting: async () => ROUTING });
  return { generation, calls };
}

async function settle(fake, jobId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const job = fake.jobs.get(jobId);
    if (job !== undefined && (job.status === 'completed' || job.status === 'failed')) return job;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`job ${jobId} did not settle`);
}

const eventsOf = (fake, jobId, slotIndex) => fake.attempts
  .filter((row) => row.jobId === jobId && (slotIndex === undefined || row.slotIndex === slotIndex))
  .map((row) => {
    const decision = row.decision === 'pass' || row.decision === 'reject' ? `:${row.decision}` : '';
    return `${row.slotIndex}:${row.attemptNo}:${row.kind}${decision}`;
  });

test('judge verdict: PASS needs clean checks, no issues and the target band', () => {
  const clean = judgeVerdict({
    test: 'TWK', audit: { decision: 'PASS', checks: CHECKS, issues: [], instructions: [] },
    solver: SOLVER, optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  });
  assert.equal(clean.pass, true);
  assert.equal(clean.band.total, 3);

  const withIssue = judgeVerdict({
    test: 'TWK',
    audit: { decision: 'REJECT', checks: CHECKS, issues: [{ category: 'language', detail: 'stem ambigu' }], instructions: ['perjelas stem'] },
    solver: SOLVER, optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  });
  assert.equal(withIssue.pass, false);
  assert.deepEqual(withIssue.instructions, ['perjelas stem']);

  const failedCheck = judgeVerdict({
    test: 'TWK',
    audit: { decision: 'PASS', checks: { ...CHECKS, answer_key: 'fail' }, issues: [], instructions: [] },
    solver: SOLVER, optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  });
  assert.equal(failedCheck.pass, false, 'a failing dimension blocks PASS even when the decision says PASS');

  const wrongBand = judgeVerdict({
    test: 'TWK', audit: { decision: 'PASS', checks: CHECKS, issues: [], instructions: [] },
    solver: { ...SOLVER, k1: { score: 0 }, k2: { score: 0 }, k3: { score: 0 } },
    optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  });
  assert.equal(wrongBand.pass, false);
  assert.ok(wrongBand.instructions.some((line) => line.includes('target medium')));

  assert.throws(() => judgeVerdict({
    test: 'TWK', audit: { decision: 'MAYBE', checks: CHECKS, issues: [], instructions: [] },
    solver: SOLVER, optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  }));
  assert.throws(() => judgeVerdict({
    test: 'TWK', audit: { decision: 'PASS', checks: { ...CHECKS, visual: 'maybe' }, issues: [], instructions: [] },
    solver: SOLVER, optionKeys: ['A', 'B', 'C', 'D', 'E'], targetDifficulty: 'medium',
  }));
});

test('specialist prompts name their test and carry the v4 candidate contract', () => {
  for (const [test, marker] of [['TWK', 'KEKHUSUSAN TWK'], ['TIU', 'KEKHUSUSAN TIU'], ['TKP', 'KEKHUSUSAN TKP']]) {
    const messages = buildSpecialistMessages({ count: 1, test, label: 'Nasionalisme', goal: 'tujuan', difficulty: 'medium' });
    assert.match(messages[0].content, new RegExp(test));
    assert.ok(messages[1].content.includes(marker), `${test} doctrine is present`);
    assert.ok(messages[1].content.includes('optionRationale'));
    assert.ok(messages[1].content.includes('visualSpec'));
  }

  const regenerated = buildSpecialistMessages({
    count: 1, test: 'TWK', label: 'label', goal: 'goal', difficulty: 'medium',
    feedback: ['perjelas opsi B'], previousQuestion: { stem: 'lama' },
  });
  assert.ok(regenerated[1].content.includes('perjelas opsi B'));
  assert.ok(regenerated[1].content.includes('KONTEKS PERBAIKAN'));
});

test('central judge prompt states the checks and the no-rewrite rule', () => {
  const messages = buildCentralJudgeMessages({
    question: candidate('x'), test: 'TWK', competency: { id: 'c1', label: 'l', goal: 'g' },
    targetDifficulty: 'medium', solver: SOLVER,
  });
  assert.ok(messages[1].content.includes('Quality Judge pusat'));
  assert.ok(messages[1].content.includes('answerKey'));
  assert.ok(messages[1].content.includes('DILARANG memperbaiki'));
});

test('specialist runner: deterministic gate, blind solve, central judge, store', async () => {
  const fake = fakePrisma();
  const script = { candidates: [candidate('satu'), candidate('dua')] };
  const { generation, calls } = service(fake, script);
  const { jobId } = await generation.createJob({
    competencyIds: ['c1', 'c2'], count: 2, difficulty: 'medium', workflow: 'specialist_v1',
  });
  const job = await settle(fake, jobId);

  assert.equal(job.status, 'completed');
  assert.equal(job.workflowVersion, 'specialist_v1');
  // Two slots may interleave under the bounded pool; the per-slot sequence is what matters.
  assert.deepEqual(eventsOf(fake, jobId).sort(), [
    '0:1:generated', '0:1:reviewed:pass', '0:1:stored:pass',
    '1:1:generated', '1:1:reviewed:pass', '1:1:stored:pass',
  ]);
  assert.deepEqual(
    calls.map((call) => call.seam).sort(),
    ['prepare', 'prepare', 'prepare', 'prepare', 'store', 'store'],
    'the pre-judge gate and the transactional store each run the deterministic checks',
  );
  const generated = fake.attempts.filter((row) => row.jobId === jobId && row.kind === 'generated');
  assert.ok(generated.every((row) => row.reviewJson.includes('"usage"')), 'token usage is kept for the experiment metrics');
  const reviewed = fake.attempts.filter((row) => row.jobId === jobId && row.kind === 'reviewed');
  assert.ok(reviewed.every((row) => row.reviewerPromptVersion.startsWith('central_quality_judge@')));

  const report = await generation.getReport(jobId);
  assert.equal(report.produced, 2);
  assert.equal(report.workflowVersion, 'specialist_v1');
});

test('specialist runner: deterministic refusal spends no judge tokens and regenerates', async () => {
  const fake = fakePrisma();
  const script = { candidates: [candidate('REJECTME'), candidate('pengganti'), candidate('lain')] };
  const { generation } = service(fake, script, {
    prepare: (input) => (input.question.stem.includes('REJECTME')
      ? { ok: false, duplicate: false, checks: [{ id: 'V-16', passed: false, message: 'bahasa gagal' }] }
      : { ok: true, duplicate: false, checks: [] }),
  });
  const { jobId } = await generation.createJob({
    competencyIds: ['c1', 'c2'], count: 2, difficulty: 'medium', workflow: 'specialist_v1',
  });
  await settle(fake, jobId);

  const events = fake.attempts.filter((row) => row.jobId === jobId);
  const rejected = events.find((row) => row.kind === 'technical_reject');
  assert.ok(rejected, 'the deterministic refusal is recorded');
  assert.equal(rejected.reviewJson.includes('V-16'), true);
  assert.equal(events.filter((row) => row.kind === 'reviewed').length, 2, 'only passing candidates reach the judge');
  assert.equal(events.filter((row) => row.kind === 'stored').length, 2);
  assert.ok(events.some((row) => row.slotIndex === 0 && row.attemptNo === 2 && row.kind === 'generated'));
});

test('specialist runner: judge feedback reaches the regenerated prompt', async () => {
  const fake = fakePrisma();
  const script = {
    candidates: [candidate('pertama'), candidate('kedua')],
    verdicts: [
      { decision: 'REJECT', checks: CHECKS, issues: [{ category: 'language', detail: 'stem ambigu' }], instructions: ['perjelas stem'] },
      { decision: 'PASS', checks: CHECKS, issues: [], instructions: [] },
    ],
    generatorPrompts: [],
  };
  const { generation } = service(fake, script);
  const { jobId } = await generation.createJob({
    competencyIds: ['c1'], count: 1, difficulty: 'medium', workflow: 'specialist_v1',
  });
  await settle(fake, jobId);

  assert.equal(script.generatorPrompts.length, 2);
  assert.ok(script.generatorPrompts[1].includes('stem ambigu'));
  assert.deepEqual(eventsOf(fake, jobId).sort(), [
    '0:1:generated', '0:1:reviewed:reject', '0:2:generated', '0:2:reviewed:pass', '0:2:stored:pass',
  ]);
});

test('specialist runner: a completed job is never re-run on restart', async () => {
  const fake = fakePrisma();
  const script = { candidates: [candidate('sekali')] };
  const { generation } = service(fake, script);
  const { jobId } = await generation.createJob({
    competencyIds: ['c1'], count: 1, difficulty: 'medium', workflow: 'specialist_v1',
  });
  await settle(fake, jobId);
  const before = fake.attempts.length;
  await generation.runJob(jobId);
  assert.equal(fake.attempts.length, before);
  assert.equal(script.candidates.length, 1, 'no second generator call after storage');
});
