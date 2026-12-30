/**
 * reviewed_v1 pure decisions: output parsing and the generation request rules
 * (QUESTION_GENERATION §5–§7, VALIDATION §2 "generation").
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractQuestions, parseJsonOutput, toReviewedJobReport } from '../src/domain/generation.js';
import { parseGenerationRequest } from '../src/domain/generation-input.js';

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

test('the reviewed report carries event-derived counts and no token/cost field', () => {
  const job = {
    id: 'j1', workflowVersion: 'reviewed_v1', status: 'completed', count: 2,
    difficultyPlanJson: JSON.stringify({ difficulty: 'medium' }),
    competencyIdsJson: JSON.stringify(['c1', 'c2']),
  };
  const slots = [
    { slotIndex: 0, agent: 'A', competencyId: 'c1', difficulty: 'medium' },
    { slotIndex: 1, agent: 'B', competencyId: 'c2', difficulty: 'medium' },
  ];
  const events = [
    { slotIndex: 0, attemptNo: 1, kind: 'generated', agent: 'A', competencyId: 'c1', difficulty: 'medium' },
    { slotIndex: 0, attemptNo: 1, kind: 'reviewed', agent: 'A', competencyId: 'c1', difficulty: 'medium', decision: 'pass' },
    { slotIndex: 0, attemptNo: 1, kind: 'stored', agent: 'A', competencyId: 'c1', difficulty: 'medium', decision: 'pass', questionId: 'q1' },
    { slotIndex: 1, attemptNo: 1, kind: 'generated', agent: 'B', competencyId: 'c2', difficulty: 'medium' },
    { slotIndex: 1, attemptNo: 1, kind: 'failed', agent: 'B', competencyId: 'c2', difficulty: 'medium', failureCategory: 'timeout' },
  ];
  const report = toReviewedJobReport(job, slots, events);
  assert.equal(report.produced, 1);
  assert.equal(report.partial, true);
  assert.equal(report.slots.length, 2);
  assert.deepEqual(report.failureCategories, { timeout: 1 });
  const text = JSON.stringify(report).toLowerCase();
  for (const banned of ['token', 'cost', 'price', 'usage']) assert.equal(text.includes(banned), false, `report leaks ${banned}`);
});

test('generation request requires exactly one difficulty plan', () => {
  assert.deepEqual(parseGenerationRequest({ competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1, hard: 2 } }), {
    competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1, medium: 0, hard: 2 },
  });
  assert.deepEqual(parseGenerationRequest({ competencyIds: ['c1'], count: 2, difficultyMix: { medium: 2 } }), {
    competencyIds: ['c1'], count: 2, difficultyMix: { easy: 0, medium: 2, hard: 0 },
  });
  const bad = [
    { competencyIds: ['c1'], count: 2 },
    { competencyIds: ['c1'], count: 2, difficulty: 'easy', difficultyMix: { easy: 2 } },
    { competencyIds: ['c1'], count: 3, difficultyMix: { easy: 1 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 3, hard: -1 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1.5, hard: 0.5 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: '1', hard: '1' } },
    { competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1, hard: 1, wild: 1 } },
    { competencyIds: ['c1'], count: 2, difficultyMix: null },
  ];
  for (const body of bad) assert.throws(() => parseGenerationRequest(body), (error) => error.code === 'VALIDATION_FAILED');
});
