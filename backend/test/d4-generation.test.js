/**
 * D4 self-check: batch planning, the partial-output aggregation, the restart
 * decision, output parsing and the generation request rules (GENERATION_JOBS §2,
 * §3, §5; QUESTION_GENERATION §5–§7).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/errors.js';
import {
  aggregateJob, extractQuestions, isRetryable, parseJsonOutput, planBatches, restartDecision, toJobReport, toReviewedJobReport,
} from '../src/domain/generation.js';
import { parseGenerationRequest } from '../src/domain/generation-input.js';

test('batching splits the count and never exceeds the per-call size', () => {
  assert.deepEqual(planBatches({ count: 12, maxContext: null }), [5, 5, 2]);
  assert.deepEqual(planBatches({ count: 3, maxContext: null }), [3]);
  assert.equal(planBatches({ count: 100, maxContext: null }).reduce((a, b) => a + b, 0), 100);
});

test('a small context yields more, smaller batches and never zero', () => {
  assert.deepEqual(planBatches({ count: 10, maxContext: 4500 }), [2, 2, 2, 2, 2]);
  const tiny = planBatches({ count: 3, maxContext: 100 });
  assert.deepEqual(tiny, [1, 1, 1]);
});

test('partial output: questions from successful batches are counted and kept (AUD-95)', () => {
  const batches = [
    { status: 'completed', requested: 5, produced: 5, rejected: 0 },
    { status: 'completed', requested: 5, produced: 4, rejected: 1 },
    { status: 'failed', requested: 2, produced: 0, rejected: 0 },
  ];
  // created = every candidate the provider returned in a completed batch (5 + 5); failed = the shortfall inside
  // the second batch (1) plus every question the failed batch was asked for (2).
  assert.deepEqual(aggregateJob(batches), { status: 'completed', produced: 9, created: 10, rejected: 1, failed: 3, partial: true });
});

test('a complete job is not partial; a job with no successful batch fails', () => {
  const complete = aggregateJob([{ status: 'completed', requested: 2, produced: 2, rejected: 0 }]);
  assert.deepEqual(complete, { status: 'completed', produced: 2, created: 2, rejected: 0, failed: 0, partial: false });
  const failed = aggregateJob([
    { status: 'failed', requested: 3, produced: 0, rejected: 0 },
    { status: 'failed', requested: 2, produced: 0, rejected: 0 },
  ]);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failed, 5, 'a failed batch loses every question it was asked for');
  assert.equal(failed.partial, false, 'nothing produced means nothing partial');
});

test('an interrupted batch with earlier output is partial', () => {
  const aggregate = aggregateJob([
    { status: 'completed', requested: 4, produced: 4, rejected: 0 },
    { status: 'interrupted', requested: 3, produced: 0, rejected: 0 },
  ]);
  assert.equal(aggregate.status, 'completed');
  assert.equal(aggregate.partial, true);
  assert.equal(aggregate.failed, 3);
});

test('restart: queued resumes, running with a sent batch interrupts, terminal untouched', () => {
  assert.deepEqual(restartDecision({ id: 'j', status: 'queued' }, [{ id: 'b1', status: 'queued' }]), { action: 'resume' });
  assert.deepEqual(
    restartDecision({ id: 'j', status: 'running' }, [{ id: 'b1', status: 'committed' }, { id: 'b2', status: 'sent' }, { id: 'b3', status: 'queued' }]),
    { action: 'interrupt', markBatches: ['b2'], dropBatches: ['b3'] },
  );
  for (const status of ['completed', 'failed', 'interrupted']) {
    assert.deepEqual(restartDecision({ id: 'j', status }, []), { action: 'none' });
  }
});

test('a restart never resumes a sent batch that produced nothing', () => {
  const decision = restartDecision({ id: 'j', status: 'running' }, [{ id: 'b1', status: 'sent' }]);
  assert.equal(decision.action, 'interrupt');
  assert.deepEqual(decision.markBatches, ['b1']);
});

test('retry is offered for failed and interrupted only', () => {
  assert.equal(isRetryable('failed'), true);
  assert.equal(isRetryable('interrupted'), true);
  for (const status of ['queued', 'running', 'completed']) assert.equal(isRetryable(status), false);
});

test('output parsing accepts bare JSON and a fenced block', () => {
  assert.deepEqual(parseJsonOutput('{"questions":[]}'), { questions: [] });
  assert.deepEqual(parseJsonOutput('```json\n{"questions":[]}\n```'), { questions: [] });
  assert.equal(parseJsonOutput('Sorry, I cannot.'), null);
  assert.equal(extractQuestions({ items: [] }), null);
});

test('a candidate that is not an object is unparsed, not a question and not a rejection (QUESTION_GENERATION §4)', () => {
  const entries = extractQuestions({ questions: [{ stem: 'a' }, 'junk', null] });
  assert.equal(entries.length, 3, 'every entry keeps its index so the refusal can name it');
  assert.equal(entries.filter((entry) => typeof entry.question === 'object' && entry.question !== null).length, 1);
});

test('the job report carries counts, batches and no token/cost field', () => {
  const job = { id: 'j1', status: 'completed', count: 6, producedCount: 4, createdCount: 5, rejectedCount: 1, failedCount: 1, partial: 1 };
  const batches = [
    { id: 'j1-b1', status: 'completed', failureCategory: null, draftQuestionIds: '["a","b"]', rawResponseRef: '{"questions":[]}\n[counts: success=3]\n[rejected: #3]' },
    { id: 'j1-b2', status: 'failed', failureCategory: 'timeout', draftQuestionIds: '[]', rawResponseRef: 'timed out\n[counts: failed=3]' },
  ];
  const report = toJobReport(job, batches, [{ questionId: 'a', stem: 's', lifecycle: 'active' }]);
  assert.equal(report.partial, true);
  assert.deepEqual(
    { produced: report.produced, created: report.created, rejected: report.rejected, failed: report.failed, unparsed: report.unparsed },
    { produced: 4, created: 5, rejected: 1, failed: 1, unparsed: 0 },
  );
  assert.deepEqual(report.failureCategories, { timeout: 1 });
  assert.equal(report.batches[1].failureCategory, 'timeout');
  assert.deepEqual(
    report.batches.map((batch) => [batch.produced, batch.rejected, batch.unparsed]),
    [[2, 1, 0], [0, 0, 0]],
    'each batch reports its own counts',
  );
  assert.equal(report.batches[1].rawResponseRef, 'timed out', 'the runner bookkeeping is not provider text');
  assert.deepEqual(report.questions, [{ questionId: 'a', stem: 's', lifecycle: 'active' }]);
  const text = JSON.stringify(report).toLowerCase();
  for (const banned of ['token', 'cost', 'price', 'usage']) assert.equal(text.includes(banned), false, `report leaks ${banned}`);
});

test('generation request: difficultyMix is the other accepted difficulty form', () => {
  assert.deepEqual(parseGenerationRequest({ competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1, hard: 2 } }), {
    competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1, medium: 0, hard: 2 },
  });
  assert.deepEqual(parseGenerationRequest({ competencyIds: ['c1'], count: 2, difficultyMix: { medium: 2 } }), {
    competencyIds: ['c1'], count: 2, difficultyMix: { easy: 0, medium: 2, hard: 0 },
  });
  const bad = [
    // Neither form.
    { competencyIds: ['c1'], count: 2 },
    // Both forms.
    { competencyIds: ['c1'], count: 2, difficulty: 'easy', difficultyMix: { easy: 2 } },
    // Counts that do not sum to count.
    { competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1 } },
    // Negative, fractional, string and unknown-label counts.
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 3, hard: -1 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1.5, hard: 0.5 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: '1', hard: '1' } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1, hard: 1, wild: 1 } },
    // Not an object.
    { competencyIds: ['c1'], count: 1, difficultyMix: 'easy' },
  ];
  for (const body of bad) {
    assert.throws(() => parseGenerationRequest(body), (error) => error instanceof AppError && error.code === 'VALIDATION_FAILED');
  }
});

test('reviewed report: counts, per-slot view, no candidate text', () => {
  const job = { id: 'j1', status: 'completed', count: 1, workflowVersion: 'reviewed_v1' };
  const slots = [{ slotIndex: 0, agent: 'A', competencyId: 'c1', difficulty: 'easy' }];
  const events = [
    { slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A', competencyId: 'c1', difficulty: 'easy', candidateJson: '{"stem":"x"}' },
    { slotIndex: 0, attemptNo: 1, kind: 'reviewed', agent: 'A', competencyId: 'c1', difficulty: 'easy', decision: 'pass', reviewJson: '{"instructions":["a"]}' },
    { slotIndex: 0, attemptNo: 1, kind: 'stored', agent: 'A', competencyId: 'c1', difficulty: 'easy', questionId: 'q1' },
  ];
  const report = toReviewedJobReport(job, slots, events);
  assert.deepEqual(
    { requested: report.requested, created: report.created, approved: report.approved, produced: report.produced, failed: report.failed },
    { requested: 1, created: 1, approved: 1, produced: 1, failed: 0 },
  );
  assert.equal(report.partial, false);
  assert.deepEqual(report.slots, [{
    slotIndex: 0, agent: 'A', competencyId: 'c1', difficulty: 'easy', status: 'stored',
    attempts: 1, questionId: 'q1', replacesSlotIndex: null, lastDecision: 'pass', lastFeedback: 'a',
  }]);
  assert.equal(JSON.stringify(report).includes('"stem"'), false);
});

test('generation request: unknown field, bad count, bad difficulty, empty set are field errors', () => {
  const bad = [
    { competencyIds: ['c1'], count: 1, difficulty: 'easy', providerId: 'p' },
    { competencyIds: ['c1'], count: 0, difficulty: 'easy' },
    { competencyIds: ['c1'], count: 1000, difficulty: 'easy' },
    { competencyIds: ['c1'], count: 1, difficulty: 'impossible' },
    { competencyIds: [], count: 1, difficulty: 'easy' },
    { competencyIds: ['c1', 'c1'], count: 1, difficulty: 'easy' },
  ];
  for (const body of bad) {
    assert.throws(() => parseGenerationRequest(body), (error) => error instanceof AppError && error.code === 'VALIDATION_FAILED');
  }
  assert.deepEqual(parseGenerationRequest({ competencyIds: ['c1'], count: 2, difficulty: 'medium' }), {
    competencyIds: ['c1'], count: 2, difficulty: 'medium',
  });
});
