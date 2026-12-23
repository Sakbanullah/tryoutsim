/**
 * Crash/resume semantics of the reviewed-generation state machine. Each case
 * replays a persisted `generation_attempt` event log after a simulated crash and
 * asserts what work resume may derive. The runner itself is deliberately absent:
 * only the pure pipeline module is exercised.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_ATTEMPTS,
  deriveSlot,
  planSlots,
  replacementSlotFor,
  scoreDifficulty,
  summarizeReviewedJob,
} from '../src/domain/generation-pipeline.js';

const event = (slotIndex, attemptNo, kind, extra = {}) => ({ slotIndex, attemptNo, kind, ...extra });
const generated = (slotIndex, attemptNo, extra) => event(slotIndex, attemptNo, 'generated', extra);
const reviewed = (slotIndex, attemptNo, decision, extra) => event(slotIndex, attemptNo, 'reviewed', { decision, ...extra });
const stored = (slotIndex, attemptNo, extra) => event(slotIndex, attemptNo, 'stored', extra);

test('crash after generated event: resume reviews the candidate, does not regenerate or store', () => {
  const events = [generated(0, 1)];

  const resumed = deriveSlot(events);
  assert.equal(resumed.status, 'generated');
  assert.equal(resumed.attemptNo, 1);
  assert.equal(resumed.nextAction, 'review');
  assert.equal(resumed.needsReview, true);
  assert.equal(resumed.needsRegeneration, false);
  assert.equal(resumed.needsFinalization, false);
  assert.equal(resumed.complete, false);
  assert.equal(events.length, 1, 'resume does not append a regeneration event');
  assert.equal(events.some((row) => row.kind === 'stored'), false, 'nothing is stored before PASS');

  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'medium' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events });
  assert.equal(summary.created, 1);
  assert.equal(summary.produced, 0);
  assert.equal(summary.approved, 0);
  assert.equal(summary.regenerationAttempts, 0);
});

test('crash after PASS review: resume finalizes and never re-asks the generator', () => {
  const events = [generated(0, 1), reviewed(0, 1, 'pass')];

  const resumed = deriveSlot(events);
  assert.equal(resumed.status, 'passed');
  assert.equal(resumed.nextAction, 'validate');
  assert.equal(resumed.needsFinalization, true);
  assert.equal(resumed.needsReview, false);
  assert.equal(resumed.needsRegeneration, false);
  assert.equal(resumed.complete, false);
  assert.equal(events.filter((row) => row.kind === 'generated').length, 1, 'generator is not asked again');
  assert.equal(events.some((row) => row.kind === 'stored'), false, 'PASS alone does not store');

  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events });
  assert.equal(summary.approved, 1);
  assert.equal(summary.produced, 0, 'approved is not produced');
  assert.equal(summary.partial, false, 'no stored question means failed/interrupted, not partial');
});

test('crash after stored: slot is terminal and replay never yields a second store', () => {
  const events = [
    generated(0, 1),
    reviewed(0, 1, 'pass'),
    stored(0, 1, { questionId: 'q0' }),
  ];

  const resumed = deriveSlot(events);
  assert.equal(resumed.status, 'stored');
  assert.equal(resumed.attemptNo, 1);
  assert.equal(resumed.nextAction, 'none');
  assert.equal(resumed.complete, true);
  assert.deepEqual(resumed.latest, events[2]);

  // A crash may replay the log and a stray retry may append later attempts; the
  // stored outcome must still win and still count as exactly one question.
  const replayed = deriveSlot([
    ...events,
    generated(0, 2),
    reviewed(0, 2, 'pass'),
    stored(0, 2, { questionId: 'q0-again' }),
  ]);
  assert.equal(replayed.status, 'stored');
  assert.equal(replayed.attemptNo, 1);
  assert.equal(replayed.complete, true);

  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events: [...events, ...events] });
  assert.equal(summary.produced, 1, 'replayed stored events produce one question');
});

test('three rejects then PASS within four attempts: regenerates in place, no replacement', () => {
  const events = [];
  const seen = [];
  for (let attemptNo = 1; attemptNo <= 3; attemptNo += 1) {
    events.push(generated(0, attemptNo), reviewed(0, attemptNo, 'reject'));
    seen.push(deriveSlot(events));
  }
  assert.deepEqual(seen.map((state) => [state.status, state.attemptNo, state.nextAction]), [
    ['rejected', 1, 'regenerate'],
    ['rejected', 2, 'regenerate'],
    ['rejected', 3, 'regenerate'],
  ]);

  events.push(generated(0, MAX_ATTEMPTS), reviewed(0, MAX_ATTEMPTS, 'pass'));
  const resumed = deriveSlot(events);
  assert.equal(resumed.status, 'passed');
  assert.equal(resumed.attemptNo, MAX_ATTEMPTS);
  assert.equal(resumed.nextAction, 'validate');
  assert.equal(resumed.needsReplacement, false);
  assert.equal(events.filter((row) => row.kind === 'generated').length, MAX_ATTEMPTS);

  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'hard' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events });
  assert.equal(summary.rejected, 3);
  assert.equal(summary.regenerationAttempts, 3);
  assert.equal(summary.produced, 0);
});

test('four rejects exhausts the original and allows exactly one matching replacement', () => {
  const slots = planSlots({ competencyIds: ['c1', 'c2'], count: 2, difficulty: 'hard' });
  const events = [];
  for (let attemptNo = 1; attemptNo <= MAX_ATTEMPTS; attemptNo += 1) {
    events.push(generated(1, attemptNo), reviewed(1, attemptNo, 'reject'));
  }

  const resumed = deriveSlot(events);
  assert.equal(resumed.status, 'exhausted');
  assert.equal(resumed.attemptNo, MAX_ATTEMPTS);
  assert.equal(resumed.nextAction, 'replace');
  assert.equal(resumed.needsReplacement, true);
  assert.equal(resumed.needsRegeneration, false);

  const replacement = replacementSlotFor(slots, 1);
  assert.equal(replacement.slotIndex, 2);
  assert.equal(replacement.replacesSlotIndex, 1);
  assert.equal(replacement.agent, slots[1].agent);
  assert.equal(replacement.competencyId, slots[1].competencyId);
  assert.equal(replacement.difficulty, slots[1].difficulty);
  assert.equal(replacement.slotIndex >= 2, true, 'replacement slotIndex is beyond the original count');

  slots.push(replacement);
  assert.throws(() => replacementSlotFor(slots, 1), /already has its replacement/);

  // The replacement starts at attempt 1; its first generation is not a regeneration.
  const replacementEvents = [generated(2, 1), reviewed(2, 1, 'pass'), stored(2, 1, { questionId: 'q1' })];
  const summary = summarizeReviewedJob({ requested: 2, slots, events: [...events, ...replacementEvents] });
  assert.equal(summary.produced, 1);
  assert.equal(summary.regenerationAttempts, 3, 'only attempts 2..4 of slot 1 count');
  assert.equal(summary.approved, 1);
  assert.equal(summary.partial, true, 'slot 0 never stored, replacement did');
});

test('band mismatch: total and band are recomputed from K scores, forged values ignored', () => {
  const forged = { k1: 0, k2: 0, k3: 0, total: 6, band: 'hard' };
  assert.deepEqual(scoreDifficulty(forged), { total: 0, band: 'easy' });

  const generous = { k1: { score: 2 }, k2: { score: 2 }, k3: { score: 0 }, total: 1, band: 'easy' };
  assert.deepEqual(scoreDifficulty(generous), { total: 4, band: 'medium' });

  const strict = { k1: 0, k2: 1, k3: 2 };
  assert.deepEqual(scoreDifficulty(strict), { total: 3, band: 'medium' });

  // A reviewer score outside 0..2 cannot smuggle in a trusted total.
  assert.throws(() => scoreDifficulty({ k1: 3, k2: 0, k3: 0, total: 3 }), /integer from 0 to 2/);
  assert.throws(() => scoreDifficulty({ k1: '0', k2: 0, k3: 0, total: 0 }), /integer from 0 to 2/);
});

test('refusal after PASS review rejects the attempt, while a stored attempt wins over a refusal', () => {
  const afterPassTechnical = [generated(0, 1), reviewed(0, 1, 'pass'), event(0, 1, 'technical_reject')];
  const technical = deriveSlot(afterPassTechnical);
  assert.equal(technical.status, 'rejected');
  assert.equal(technical.nextAction, 'regenerate');
  assert.equal(technical.needsRegeneration, true);
  assert.equal(technical.needsFinalization, false);
  assert.equal(technical.complete, false);

  const afterPassDuplicate = [generated(0, 1), reviewed(0, 1, 'pass'), event(0, 1, 'duplicate')];
  assert.equal(deriveSlot(afterPassDuplicate).status, 'rejected');

  const slots = planSlots({ competencyIds: ['c1'], count: 1, difficulty: 'easy' });
  const summary = summarizeReviewedJob({ requested: 1, slots, events: afterPassDuplicate });
  assert.equal(summary.approved, 1, 'the PASS was observed');
  assert.equal(summary.produced, 0, 'nothing stored');
  assert.equal(summary.rejected, 1);
  assert.equal(summary.partial, false);

  // The same attempt cannot end up both stored and refused: stored is terminal.
  const contradictory = [
    generated(0, 1),
    reviewed(0, 1, 'pass'),
    stored(0, 1, { questionId: 'q0' }),
    event(0, 1, 'technical_reject'),
  ];
  const terminal = deriveSlot(contradictory);
  assert.equal(terminal.status, 'stored');
  assert.equal(terminal.nextAction, 'none');
  assert.equal(terminal.complete, true);
  const contradictorySummary = summarizeReviewedJob({ requested: 1, slots, events: contradictory });
  assert.equal(contradictorySummary.produced, 1);
  assert.equal(contradictorySummary.rejected, 1, 'the refusal is logged but cannot unproduce the question');
});

test('summary keeps approved/produced distinct, dedupes rejections and reports partial correctly', () => {
  const slots = planSlots({ competencyIds: ['c1', 'c2'], count: 2, difficulty: 'easy' });

  // Slot 0 stored on attempt 1 after one review reject; slot 1's attempt 1 is
  // refused twice (review + duplicate) and attempt 2 is never stored.
  const events = [
    generated(0, 1),
    reviewed(0, 1, 'reject'),
    generated(0, 2),
    reviewed(0, 2, 'pass'),
    stored(0, 2, { questionId: 'q0' }),

    generated(1, 1),
    reviewed(1, 1, 'reject'),
    event(1, 1, 'duplicate'),
    generated(1, 2),
    reviewed(1, 2, 'pass'),
  ];

  const summary = summarizeReviewedJob({ requested: 2, slots, events });
  assert.equal(summary.approved, 2, 'both slots saw a PASS');
  assert.equal(summary.produced, 1, 'only one slot reached storage');
  assert.equal(summary.rejected, 2, 'slot 1 attempt 1 counts once despite two refusal events');
  assert.equal(summary.created, 4);
  assert.equal(summary.regenerationAttempts, 2);
  assert.equal(summary.partial, true);

  const nothingProduced = summarizeReviewedJob({ requested: 2, slots, events: events.filter((row) => row.kind !== 'stored') });
  assert.equal(nothingProduced.produced, 0);
  assert.equal(nothingProduced.partial, false, 'zero stored is failed, not partial');

  const allProducedEvents = [
    ...events,
    stored(1, 2, { questionId: 'q1' }),
  ];
  const complete = summarizeReviewedJob({ requested: 2, slots, events: allProducedEvents });
  assert.equal(complete.produced, 2);
  assert.equal(complete.partial, false);
});
