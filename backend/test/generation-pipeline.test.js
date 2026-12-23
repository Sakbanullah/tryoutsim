/**
 * Pure reviewed-generation state machine (reviewed_v1): slot planning, band
 * recomputation, per-slot derivation, replacements and report counts.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGENTS,
  EVENT_KINDS,
  MAX_ATTEMPTS,
  MAX_REPLACEMENTS,
  REVIEWED_WORKFLOW,
  deriveSlot,
  planSlots,
  replacementSlotFor,
  scoreDifficulty,
  summarizeReviewedJob,
} from '../src/domain/generation-pipeline.js';

const event = (slotIndex, attemptNo, kind, extra = {}) => ({ slotIndex, attemptNo, kind, ...extra });

test('reviewed constants are the frozen workflow values', () => {
  assert.equal(REVIEWED_WORKFLOW, 'reviewed_v1');
  assert.equal(MAX_ATTEMPTS, 4);
  assert.equal(MAX_REPLACEMENTS, 1);
  assert.deepEqual(AGENTS, ['A', 'B']);
  assert.deepEqual(EVENT_KINDS, ['generated', 'reviewed', 'technical_reject', 'duplicate', 'failed', 'stored']);
});

test('planSlots round-robins competency, alternates agent and uses the single difficulty', () => {
  const slots = planSlots({ competencyIds: ['c1', 'c2', 'c3'], count: 5, difficulty: 'medium' });
  assert.deepEqual(slots.map((slot) => [slot.slotIndex, slot.competencyId, slot.agent, slot.difficulty]), [
    [0, 'c1', 'A', 'medium'],
    [1, 'c2', 'B', 'medium'],
    [2, 'c3', 'A', 'medium'],
    [3, 'c1', 'B', 'medium'],
    [4, 'c2', 'A', 'medium'],
  ]);
});

test('planSlots allocates a difficulty mix deterministically in easy/medium/hard order', () => {
  const slots = planSlots({
    competencyIds: ['c1'], count: 4, difficultyMix: { easy: 1, hard: 1, medium: 2 },
  });
  assert.deepEqual(slots.map((slot) => slot.difficulty), ['easy', 'medium', 'medium', 'hard']);
  assert.deepEqual(slots.map((slot) => slot.agent), ['A', 'B', 'A', 'B']);
});

test('planSlots rejects bad counts, duplicate competencies and incomplete mixes', () => {
  assert.throws(() => planSlots({ competencyIds: [], count: 1, difficulty: 'easy' }), /competencyIds/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 0, difficulty: 'easy' }), /positive integer/);
  assert.throws(() => planSlots({ competencyIds: ['c1', 'c1'], count: 2, difficulty: 'easy' }), /repeat/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 2, difficulty: 'easy', difficultyMix: { easy: 2 } }), /exactly one/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1 } }), /sum to count/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1, wild: 1 } }), /Unknown/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 2, difficultyMix: { easy: 1.5, hard: 0.5 } }), /non-negative integer/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 1 }), /exactly one/);
  assert.throws(() => planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'extreme' }), /easy, medium or hard/);
});

test('scoreDifficulty recomputes the band from three integer scores only', () => {
  assert.deepEqual(scoreDifficulty({ k1: 0, k2: 0, k3: 0 }), { total: 0, band: 'easy' });
  assert.deepEqual(scoreDifficulty({ k1: 2, k2: 0, k3: 0 }), { total: 2, band: 'easy' });
  assert.deepEqual(scoreDifficulty({ k1: 2, k2: 1, k3: 0 }), { total: 3, band: 'medium' });
  assert.deepEqual(scoreDifficulty({ k1: 2, k2: 2, k3: 0 }), { total: 4, band: 'medium' });
  assert.deepEqual(scoreDifficulty({ k1: 2, k2: 2, k3: 1 }), { total: 5, band: 'hard' });
  assert.deepEqual(scoreDifficulty({ k1: 2, k2: 2, k3: 2 }), { total: 6, band: 'hard' });
  assert.deepEqual(
    scoreDifficulty({ k1: { score: 1, reason: 'a' }, k2: { score: 2, reason: 'b' }, k3: { score: 0, reason: 'c' } }),
    { total: 3, band: 'medium' },
  );
  for (const bad of [1.5, -1, 3, '1', null, undefined, { score: 2.5 }]) {
    assert.throws(() => scoreDifficulty({ k1: bad, k2: 0, k3: 0 }), /integer from 0 to 2/);
  }
});

test('deriveSlot reports empty, generated, passed, rejected, exhausted and stored slots', () => {
  assert.deepEqual(deriveSlot([]), {
    slotIndex: null,
    status: 'empty',
    attemptNo: 0,
    latest: null,
    nextAction: 'generate',
    needsReview: false,
    needsFinalization: false,
    needsRegeneration: false,
    needsReplacement: false,
    exhausted: false,
    complete: false,
  });

  const generated = deriveSlot([event(0, 1, 'generated')]);
  assert.equal(generated.status, 'generated');
  assert.equal(generated.nextAction, 'review');
  assert.equal(generated.needsReview, true);
  assert.equal(generated.latest.kind, 'generated');

  for (const reviewed of [
    deriveSlot([event(0, 1, 'generated'), event(0, 1, 'reviewed', { decision: 'pass' })]),
    deriveSlot([event(0, 1, 'reviewed', { decision: 'pass' })]),
  ]) {
    assert.equal(reviewed.status, 'passed');
    assert.equal(reviewed.nextAction, 'validate');
    assert.equal(reviewed.needsFinalization, true);
  }

  for (const rejection of ['technical_reject', 'duplicate', 'failed']) {
    const derived = deriveSlot([event(0, 1, 'generated'), event(0, 1, rejection)]);
    assert.equal(derived.status, 'rejected');
    assert.equal(derived.nextAction, 'regenerate');
    assert.equal(derived.needsRegeneration, true);
    assert.equal(derived.latest.kind, rejection);
  }

  const reviewReject = deriveSlot([event(0, 1, 'generated'), event(0, 1, 'reviewed', { decision: 'reject' })]);
  assert.equal(reviewReject.status, 'rejected');
  assert.equal(reviewReject.needsRegeneration, true);

  const exhausted = deriveSlot([event(0, 4, 'generated'), event(0, 4, 'reviewed', { decision: 'reject' })]);
  assert.equal(exhausted.status, 'exhausted');
  assert.equal(exhausted.nextAction, 'replace');
  assert.equal(exhausted.needsReplacement, true);
  assert.equal(exhausted.needsRegeneration, false);

  const stored = deriveSlot([
    event(0, 1, 'generated'),
    event(0, 1, 'reviewed', { decision: 'pass' }),
    event(0, 1, 'stored', { questionId: 'q1' }),
  ]);
  assert.equal(stored.status, 'stored');
  assert.equal(stored.complete, true);
  assert.equal(stored.nextAction, 'none');
});

test('a later event never reverses a stored slot and a passing attempt is not produced twice', () => {
  const events = [
    event(0, 1, 'generated'),
    event(0, 1, 'reviewed', { decision: 'pass' }),
    event(0, 1, 'stored', { questionId: 'q1' }),
    event(0, 2, 'generated'),
    event(0, 2, 'reviewed', { decision: 'pass' }),
  ];
  const derived = deriveSlot(events);
  assert.equal(derived.status, 'stored');
  assert.equal(derived.attemptNo, 1);
  assert.equal(derived.latest.kind, 'stored');
  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events });
  assert.equal(summary.produced, 1, 'one stored slot');
  assert.equal(summary.approved, 1, 'two PASS events still mean one approved slot');
  assert.equal(summary.created, 2);
  assert.equal(summary.regenerationAttempts, 1);
  assert.equal(summary.partial, false);
});

test('replacement slots preserve agent/competency/difficulty and are capped once per original', () => {
  const slots = planSlots({ competencyIds: ['c1', 'c2'], count: 2, difficulty: 'hard' });
  const replacement = replacementSlotFor(slots, 1);
  assert.deepEqual(replacement, {
    slotIndex: 2,
    competencyId: 'c2',
    difficulty: 'hard',
    agent: 'B',
    replacesSlotIndex: 1,
  });
  slots.push(replacement);
  assert.throws(() => replacementSlotFor(slots, 1), /already has its replacement/);
  const second = replacementSlotFor(slots, 0);
  assert.equal(second.slotIndex, 3);
  assert.equal(second.agent, 'A');
  slots.push(second);
  assert.throws(() => replacementSlotFor(slots, 0), /replacement slot cap/);
});

test('summarizeReviewedJob counts creation, review, rejection, regeneration and replacement storage', () => {
  const slots = planSlots({
    competencyIds: ['c1', 'c2'], count: 2, difficultyMix: { easy: 1, medium: 1 },
  });
  const events = [
    event(0, 1, 'generated'),
    event(0, 1, 'reviewed', { decision: 'reject' }),
    event(0, 2, 'generated'),
    event(0, 2, 'reviewed', { decision: 'pass' }),
    event(0, 2, 'stored', { questionId: 'q0' }),

    event(1, 1, 'generated'),
    event(1, 1, 'reviewed', { decision: 'reject' }),
    event(1, 2, 'generated'),
    event(1, 2, 'reviewed', { decision: 'reject' }),
    event(1, 3, 'generated'),
    event(1, 3, 'reviewed', { decision: 'reject' }),
    event(1, 4, 'generated'),
    event(1, 4, 'reviewed', { decision: 'reject' }),
  ];
  const replacement = replacementSlotFor(slots, 1);
  slots.push(replacement);
  events.push(
    event(2, 1, 'generated', { replacesSlotIndex: 1 }),
    event(2, 1, 'reviewed', { decision: 'pass', replacesSlotIndex: 1 }),
    event(2, 1, 'stored', { questionId: 'q1', replacesSlotIndex: 1 }),
  );

  assert.deepEqual(summarizeReviewedJob({ requested: 2, slots, events }), {
    requested: 2,
    created: 7,
    approved: 2,
    produced: 2,
    rejected: 5,
    failed: 0,
    regenerationAttempts: 4,
    partial: false,
    byAgent: { A: 1, B: 1 },
    byCompetency: { c1: 1, c2: 1 },
    byDifficulty: { easy: 1, medium: 1 },
  });
});

test('summarizeReviewedJob separates technical, duplicate and transport failures from produced questions', () => {
  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const events = [
    event(0, 1, 'generated'),
    event(0, 1, 'technical_reject'),
    event(0, 1, 'duplicate'),
    event(0, 2, 'generated'),
    event(0, 2, 'failed', { failureCategory: 'timeout' }),
    event(0, 3, 'failed', { failureCategory: 'timeout' }),
    event(0, 4, 'failed', { failureCategory: 'timeout' }),
  ];
  const summary = summarizeReviewedJob({ requested: 1, slots, events });
  assert.equal(summary.produced, 0);
  assert.equal(summary.partial, false, 'nothing stored is a failed job, not a partial one');
  assert.equal(summary.created, 2);
  assert.equal(summary.rejected, 1, 'two rejection events on one attempt count once');
  assert.equal(summary.failed, 3);
  assert.equal(summary.regenerationAttempts, 1);
});

test('summarizeReviewedJob reports a partial job when some slots never reach storage', () => {
  const slots = planSlots({ competencyIds: ['c1'], count: 2, difficulty: 'easy' });
  const events = [
    event(0, 1, 'generated'),
    event(0, 1, 'reviewed', { decision: 'pass' }),
    event(0, 1, 'stored', { questionId: 'q0' }),
    event(1, 1, 'failed'),
    event(1, 2, 'failed'),
    event(1, 3, 'failed'),
    event(1, 4, 'failed'),
  ];
  const summary = summarizeReviewedJob({ requested: 2, slots, events });
  assert.equal(summary.produced, 1);
  assert.equal(summary.partial, true);
  assert.equal(summary.failed, 4);
});

test('summarizeReviewedJob rejects inconsistent plans and unplanned events', () => {
  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  assert.throws(() => summarizeReviewedJob({ requested: 2, slots, events: [] }), /Original slot count/);
  assert.throws(
    () => summarizeReviewedJob({ requested: 1, slots, events: [event(5, 1, 'generated')] }),
    /unplanned slot/,
  );
  assert.throws(
    () => summarizeReviewedJob({ requested: 1, slots, events: [event(0, 5, 'generated')] }),
    /attemptNo/,
  );
  assert.throws(
    () => summarizeReviewedJob({ requested: 1, slots, events: [event(0, 1, 'reviewed')] }),
    /pass or reject/,
  );
});
