/**
 * Reviewed-generation state machine (`reviewed_v1`).
 *
 * Pure decisions only: no clock, no database, no provider. The runner writes the
 * rows this module describes; `generation_attempt` is the append-only event log.
 *
 * One original slot has at most `MAX_ATTEMPTS` attempts (one initial plus three
 * regenerations). When an original slot is exhausted it may be replaced once
 * (`MAX_REPLACEMENTS`) by a slot with `slotIndex >= count`; replacement slots keep
 * the original slot's agent, competency and difficulty. A job therefore has at
 * most `2 * count` slots.
 */

export const REVIEWED_WORKFLOW = 'reviewed_v1';
/**
 * Experiment workflow: three test-specialised generators and one central judge
 * (`prompts/specialist.v1.js`, `prompts/central-judge.v1.js`). It shares this
 * slot state machine, event log and deterministic gates with `reviewed_v1`.
 */
export const SPECIALIST_WORKFLOW = 'specialist_v1';
export const MAX_ATTEMPTS = 4;
export const MAX_REPLACEMENTS = 1;
export const AGENTS = Object.freeze(['A', 'B']);
export const EVENT_KINDS = Object.freeze([
  'generated', 'reviewed', 'technical_reject', 'duplicate', 'failed', 'stored',
]);
export const DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard']);

const REVIEW_DECISIONS = Object.freeze(['pass', 'reject']);

/** The workflows whose progress is derived from the append-only attempt log. */
export function isEventLogWorkflow(workflowVersion) {
  return workflowVersion === REVIEWED_WORKFLOW || workflowVersion === SPECIALIST_WORKFLOW;
}

/** Stage rank inside one attempt: the later stage describes the attempt's outcome. */
const STAGE_RANK = Object.freeze({
  generated: 0,
  reviewed: 1,
  technical_reject: 2,
  duplicate: 2,
  failed: 2,
  stored: 3,
});

function assertPositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer.`);
}

function assertSlotIndex(value, name = 'slotIndex') {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`);
}

function assertDifficulty(value, name = 'difficulty') {
  if (!DIFFICULTIES.includes(value)) throw new Error(`${name} must be easy, medium or hard.`);
}

/** The dimensions the central judge must report, one verdict each. */
const JUDGE_CHECKS = Object.freeze(['answer_key', 'explanation', 'options', 'competency', 'difficulty', 'language', 'visual']);

function validateEvent(event) {
  if (event === null || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('An attempt event must be an object.');
  }
  if (!EVENT_KINDS.includes(event.kind)) throw new Error(`Unknown attempt event kind: ${String(event.kind)}.`);
  assertSlotIndex(event.slotIndex);
  if (!Number.isSafeInteger(event.attemptNo) || event.attemptNo < 1 || event.attemptNo > MAX_ATTEMPTS) {
    throw new Error(`attemptNo must be an integer from 1 to ${MAX_ATTEMPTS}.`);
  }
  if (event.decision !== undefined && event.decision !== null && !REVIEW_DECISIONS.includes(event.decision)) {
    throw new Error("attempt decision must be 'pass', 'reject' or null.");
  }
  if (event.kind === 'reviewed' && !REVIEW_DECISIONS.includes(event.decision)) {
    throw new Error('A reviewed event must carry a pass or reject decision.');
  }
}

/**
 * Plan the original slots of a reviewed job. Deterministic by construction:
 * competency round-robin, agent alternating A/B, difficulty either the single
 * requested label or `difficultyMix` counts filled in easy/medium/hard order.
 *
 * @param {{competencyIds: string[], count: number, difficulty?: string,
 *   difficultyMix?: {easy?: number, medium?: number, hard?: number}}} input
 * @returns {{slotIndex: number, competencyId: string, difficulty: string, agent: 'A'|'B'}[]}
 */
export function planSlots({ competencyIds, count, difficulty, difficultyMix } = {}) {
  if (!Array.isArray(competencyIds) || competencyIds.length === 0) {
    throw new Error('competencyIds must be a non-empty array.');
  }
  /** @type {string[]} */
  const ids = competencyIds.map((id) => {
    if (typeof id !== 'string' || id.trim() === '') throw new Error('Every competency id must be a non-empty string.');
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error('competencyIds must not repeat.');
  assertPositiveInteger(count, 'count');

  const hasSingle = difficulty !== undefined && difficulty !== null;
  const hasMix = difficultyMix !== undefined && difficultyMix !== null;
  if (hasSingle === hasMix) throw new Error('Provide exactly one of difficulty or difficultyMix.');

  /** @type {string[]} */
  let perSlot;
  if (hasSingle) {
    assertDifficulty(difficulty);
    perSlot = Array.from({ length: count }, () => difficulty);
  } else {
    if (typeof difficultyMix !== 'object' || Array.isArray(difficultyMix)) {
      throw new Error('difficultyMix must be an object of easy/medium/hard counts.');
    }
    for (const key of Object.keys(difficultyMix)) {
      if (!DIFFICULTIES.includes(key)) throw new Error(`Unknown difficultyMix key: ${key}.`);
    }
    let total = 0;
    const counts = DIFFICULTIES.map((label) => {
      const value = difficultyMix[label] ?? 0;
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`difficultyMix.${label} must be a non-negative integer.`);
      }
      total += value;
      return { label, value };
    });
    if (total !== count) throw new Error('difficultyMix counts must sum to count.');
    perSlot = counts.flatMap(({ label, value }) => Array.from({ length: value }, () => label));
  }

  return Array.from({ length: count }, (_, slotIndex) => ({
    slotIndex,
    competencyId: ids[slotIndex % ids.length],
    difficulty: perSlot[slotIndex],
    agent: AGENTS[slotIndex % AGENTS.length],
  }));
}

/**
 * Recompute the difficulty total from the three reviewer scores. The reviewer's
 * own total/band is never accepted: any non-integer or out-of-range score throws.
 *
 * @param {{k1: number | {score: number}, k2: number | {score: number}, k3: number | {score: number}}} scores
 * @returns {{total: number, band: 'easy'|'medium'|'hard'}}
 */
export function scoreDifficulty({ k1, k2, k3 } = {}) {
  const component = (value, name) => {
    const score = value !== null && typeof value === 'object' ? value.score : value;
    if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 2) {
      throw new Error(`${name}.score must be an integer from 0 to 2.`);
    }
    return score;
  };
  const total = component(k1, 'k1') + component(k2, 'k2') + component(k3, 'k3');
  const band = total <= 2 ? 'easy' : total <= 4 ? 'medium' : 'hard';
  return { total, band };
}

/**
 * Turn one central-judge verdict into the runner's decision.
 *
 * The judge only says PASS/REJECT, per-dimension checks, issues and repair
 * instructions; it never supplies a replacement key, explanation or asset. The
 * difficulty band is recomputed here from the blind solver's K1/K2/K3, so a
 * judge cannot accept a band the item does not earn.
 *
 * Throws when the judge output is malformed (the attempt is `failed`, not a
 * rejection with feedback).
 *
 * @param {{test: string, audit: object, solver: object, optionKeys: string[],
 *   targetDifficulty: 'easy'|'medium'|'hard'}} input
 * @returns {{decision: 'PASS'|'REJECT', pass: boolean, band: {total: number, band: string},
 *   checks: Record<string, string>, issues: {category: string, detail: string}[],
 *   instructions: string[]}}
 */
export function judgeVerdict({ test, audit, solver, optionKeys, targetDifficulty }) {
  if (!['TWK', 'TIU', 'TKP'].includes(test)) throw new Error('test must be TWK, TIU or TKP.');
  assertDifficulty(targetDifficulty, 'targetDifficulty');
  if (!Array.isArray(optionKeys) || optionKeys.length === 0) throw new Error('optionKeys must be a non-empty array.');
  if (audit === null || typeof audit !== 'object' || Array.isArray(audit)) throw new Error('Judge output must be an object.');

  const decision = typeof audit.decision === 'string' ? audit.decision.toUpperCase() : null;
  if (decision !== 'PASS' && decision !== 'REJECT') throw new Error('Judge decision must be PASS or REJECT.');

  if (solver === null || typeof solver !== 'object' || Array.isArray(solver)) throw new Error('The blind solver result is required.');
  const band = scoreDifficulty({ k1: solver.k1, k2: solver.k2, k3: solver.k3 });

  const checks = audit.checks;
  if (checks === null || typeof checks !== 'object' || Array.isArray(checks)) throw new Error('Judge checks must be an object.');
  for (const name of JUDGE_CHECKS) {
    const value = checks[name];
    if (value !== 'pass' && value !== 'fail' && !(name === 'visual' && value === 'not_applicable')) {
      throw new Error(`Judge check ${name} must be pass, fail or not_applicable.`);
    }
  }
  const failedChecks = JUDGE_CHECKS.filter((name) => checks[name] === 'fail');

  if (!Array.isArray(audit.issues)) throw new Error('Judge issues must be an array.');
  const issues = audit.issues.map((issue) => {
    if (issue === null || typeof issue !== 'object' || Array.isArray(issue)) throw new Error('Every judge issue must be an object.');
    if (typeof issue.detail !== 'string' || issue.detail.trim() === '') throw new Error('Every judge issue needs a detail.');
    return {
      category: typeof issue.category === 'string' && issue.category.trim() !== '' ? issue.category.trim() : 'other',
      detail: issue.detail.trim(),
    };
  });
  if (!Array.isArray(audit.instructions)) throw new Error('Judge instructions must be an array.');
  const instructions = audit.instructions.map((line, index) => {
    if (typeof line !== 'string' || line.trim() === '') throw new Error(`instructions[${index}] must be a non-empty string.`);
    return line.trim();
  });

  const bandMatches = band.band === targetDifficulty;
  if (!bandMatches) {
    instructions.push(
      `Kesulitan hasil hitung ${band.total} (${band.band}); target ${targetDifficulty}. `
      + 'Tulis ulang agar band hasil hitung sama dengan target, tanpa mengubah fakta soal.',
    );
  }
  if (failedChecks.length > 0) {
    instructions.push(`Perbaiki pemeriksaan yang gagal: ${failedChecks.join(', ')}.`);
  }
  const pass = decision === 'PASS' && issues.length === 0 && failedChecks.length === 0 && bandMatches;
  if (!pass && instructions.length === 0) {
    instructions.push('Perbaiki seluruh masalah yang tercatat pada review sebelumnya.');
  }
  return { decision, pass, band, checks, issues, instructions };
}

/**
 * Derive one slot's state from its append-only events.
 *
 * Status meaning:
 * - `empty`: no attempt sent yet; the runner generates attempt 1.
 * - `generated`: candidate exists, the reviewer has not decided it yet (`needsReview`).
 * - `passed`: reviewer PASS, technical/duplicate/storage still pending (`needsFinalization`).
 * - `rejected`: this attempt was refused and attempts remain (`needsRegeneration`).
 * - `exhausted`: this attempt was refused at `MAX_ATTEMPTS`; an original slot may
 *   be replaced once by the caller, a replacement slot is finished (`needsReplacement`).
 * - `stored`: terminal success; later events, if any, never change the slot.
 *
 * A `stored` event wins over everything: no second PASS is possible.
 *
 * @param {{slotIndex: number, attemptNo: number, kind: string, decision?: string|null}[]} events
 * @returns {{slotIndex: number|null, status: string, attemptNo: number,
 *   latest: object|null, nextAction: 'generate'|'review'|'validate'|'regenerate'|'replace'|'none',
 *   needsReview: boolean, needsFinalization: boolean, needsRegeneration: boolean,
 *   needsReplacement: boolean, exhausted: boolean, complete: boolean}}
 */
export function deriveSlot(events) {
  if (!Array.isArray(events)) throw new Error('events must be an array.');
  for (const event of events) validateEvent(event);

  const sorted = [...events].sort((a, b) => a.attemptNo - b.attemptNo || STAGE_RANK[a.kind] - STAGE_RANK[b.kind]);
  const stored = sorted.find((event) => event.kind === 'stored');
  if (stored !== undefined) {
    return {
      slotIndex: stored.slotIndex,
      status: 'stored',
      attemptNo: stored.attemptNo,
      latest: stored,
      nextAction: 'none',
      needsReview: false,
      needsFinalization: false,
      needsRegeneration: false,
      needsReplacement: false,
      exhausted: false,
      complete: true,
    };
  }
  if (sorted.length === 0) {
    return {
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
    };
  }

  const attemptNo = sorted[sorted.length - 1].attemptNo;
  const current = sorted.filter((event) => event.attemptNo === attemptNo);
  const latest = current[current.length - 1];
  const rejected = current.some((event) =>
    event.kind === 'technical_reject'
    || event.kind === 'duplicate'
    || event.kind === 'failed'
    || (event.kind === 'reviewed' && event.decision === 'reject'));
  const passed = current.some((event) => event.kind === 'reviewed' && event.decision === 'pass');

  if (rejected) {
    const exhausted = attemptNo >= MAX_ATTEMPTS;
    return {
      slotIndex: latest.slotIndex,
      status: exhausted ? 'exhausted' : 'rejected',
      attemptNo,
      latest,
      nextAction: exhausted ? 'replace' : 'regenerate',
      needsReview: false,
      needsFinalization: false,
      needsRegeneration: !exhausted,
      needsReplacement: exhausted,
      exhausted,
      complete: false,
    };
  }
  if (passed) {
    return {
      slotIndex: latest.slotIndex,
      status: 'passed',
      attemptNo,
      latest,
      nextAction: 'validate',
      needsReview: false,
      needsFinalization: true,
      needsRegeneration: false,
      needsReplacement: false,
      exhausted: false,
      complete: false,
    };
  }
  return {
    slotIndex: latest.slotIndex,
    status: 'generated',
    attemptNo,
    latest,
    nextAction: 'review',
    needsReview: true,
    needsFinalization: false,
    needsRegeneration: false,
    needsReplacement: false,
    exhausted: false,
    complete: false,
  };
}

function validateSlot(slot) {
  if (slot === null || typeof slot !== 'object' || Array.isArray(slot)) throw new Error('A slot must be an object.');
  assertSlotIndex(slot.slotIndex);
  if (typeof slot.competencyId !== 'string' || slot.competencyId.trim() === '') {
    throw new Error('slot.competencyId must be a non-empty string.');
  }
  assertDifficulty(slot.difficulty, 'slot.difficulty');
  if (!AGENTS.includes(slot.agent)) throw new Error("slot.agent must be 'A' or 'B'.");
  if (slot.replacesSlotIndex !== undefined && slot.replacesSlotIndex !== null) assertSlotIndex(slot.replacesSlotIndex, 'slot.replacesSlotIndex');
}

/**
 * Derive the replacement slot for an exhausted original slot. Throws when the
 * original is unknown, when it already has its one replacement, or when the
 * `2 * count` cap is reached.
 *
 * @param {{slotIndex: number, competencyId: string, difficulty: string, agent: 'A'|'B', replacesSlotIndex?: number}[]} slots
 * @param {number} originalSlotIndex
 * @returns {{slotIndex: number, competencyId: string, difficulty: string, agent: 'A'|'B', replacesSlotIndex: number}}
 */
export function replacementSlotFor(slots, originalSlotIndex) {
  if (!Array.isArray(slots)) throw new Error('slots must be an array.');
  for (const slot of slots) validateSlot(slot);
  const originals = slots.filter((slot) => slot.replacesSlotIndex === undefined || slot.replacesSlotIndex === null);
  const count = originals.length;
  if (!Number.isSafeInteger(originalSlotIndex) || originalSlotIndex < 0 || originalSlotIndex >= count) {
    throw new Error('originalSlotIndex must identify an original slot.');
  }
  const original = originals.find((slot) => slot.slotIndex === originalSlotIndex);
  if (original === undefined) throw new Error(`Original slot ${originalSlotIndex} is missing from the plan.`);
  if (slots.length >= 2 * count) throw new Error('The job has reached its replacement slot cap.');
  const existing = slots.filter((slot) => slot.replacesSlotIndex === originalSlotIndex);
  if (existing.length >= MAX_REPLACEMENTS) {
    throw new Error(`Slot ${originalSlotIndex} already has its replacement.`);
  }
  const replacementCount = slots.length - count;
  return {
    slotIndex: count + replacementCount,
    competencyId: original.competencyId,
    difficulty: original.difficulty,
    agent: original.agent,
    replacesSlotIndex: originalSlotIndex,
  };
}

/**
 * Summarize a reviewed job for its report.
 *
 * Semantics (all counts are per finished event log):
 * - `created` — candidate rows the generator returned (`generated` events).
 * - `approved` — slots whose independent review recorded a PASS (`reviewed` with
 *   decision `pass`; the caller only records it after the recomputed band matches).
 *   A later technical/duplicate refusal can still make the same slot `rejected`.
 * - `produced` — slots with a terminal `stored` event, i.e. questions actually stored.
 * - `rejected` — attempt outcomes refused by review, technical validation or the
 *   duplicate check (one count per slot/attempt, even if two refusal events exist).
 * - `failed` — attempt outcomes where the generator/transport failed (`failed`).
 * - `regenerationAttempts` — `generated` events with `attemptNo > 1`; a replacement
 *   slot's first attempt is not a regeneration.
 * - `partial` — at least one question was stored but fewer than `requested` slots
 *   reached storage. No stored question means the job failed, not partial.
 * - `byAgent`/`byCompetency`/`byDifficulty` — stored questions grouped by the slot's
 *   planned generator/competency/difficulty (keys appear only when non-zero).
 *
 * @param {{requested: number, slots: object[], events: object[]}} input
 * @returns {{requested: number, created: number, approved: number, produced: number,
 *   rejected: number, failed: number, regenerationAttempts: number, partial: boolean,
 *   byAgent: Record<string, number>, byCompetency: Record<string, number>,
 *   byDifficulty: Record<string, number>}}
 */
export function summarizeReviewedJob({ requested, slots, events }) {
  if (!Number.isSafeInteger(requested) || requested < 0) throw new Error('requested must be a non-negative integer.');
  if (!Array.isArray(slots) || !Array.isArray(events)) throw new Error('slots and events must be arrays.');

  /** @type {Map<number, object>} */
  const slotMap = new Map();
  for (const slot of slots) {
    validateSlot(slot);
    if (slotMap.has(slot.slotIndex)) throw new Error(`Duplicate slotIndex ${slot.slotIndex}.`);
    slotMap.set(slot.slotIndex, slot);
  }
  const originals = slots.filter((slot) => slot.replacesSlotIndex === undefined || slot.replacesSlotIndex === null);
  if (originals.length !== requested) throw new Error('Original slot count must equal requested.');
  const replacementOrigins = new Set();
  for (const slot of slots) {
    if (slot.replacesSlotIndex === undefined || slot.replacesSlotIndex === null) {
      if (slot.slotIndex >= requested) throw new Error(`Original slot ${slot.slotIndex} is outside the requested range.`);
      continue;
    }
    if (slot.replacesSlotIndex >= requested) throw new Error('A replacement must point at an original slot.');
    if (slot.slotIndex < requested) throw new Error('A replacement slotIndex must be >= requested.');
    if (replacementOrigins.has(slot.replacesSlotIndex)) throw new Error(`Slot ${slot.replacesSlotIndex} has more than one replacement.`);
    replacementOrigins.add(slot.replacesSlotIndex);
    const original = slotMap.get(slot.replacesSlotIndex);
    if (original === undefined) throw new Error(`Replacement points at missing original slot ${slot.replacesSlotIndex}.`);
    if (original.agent !== slot.agent || original.competencyId !== slot.competencyId || original.difficulty !== slot.difficulty) {
      throw new Error('A replacement slot must keep the original agent, competency and difficulty.');
    }
  }
  if (slots.length > 2 * requested) throw new Error('The job has more slots than the replacement cap allows.');

  /** @type {Map<number, object[]>} */
  const bySlot = new Map();
  for (const event of events) {
    validateEvent(event);
    if (!slotMap.has(event.slotIndex) && (event.replacesSlotIndex === undefined || event.replacesSlotIndex === null)) {
      throw new Error(`Event references unplanned slot ${event.slotIndex}.`);
    }
    const group = bySlot.get(event.slotIndex) ?? [];
    group.push(event);
    bySlot.set(event.slotIndex, group);
  }

  let created = 0;
  let regenerationAttempts = 0;
  const approvedSlots = new Set();
  const producedSlots = new Set();
  const rejectedAttempts = new Set();
  const failedAttempts = new Set();
  /** @type {Record<string, number>} */
  const byAgent = {};
  /** @type {Record<string, number>} */
  const byCompetency = {};
  /** @type {Record<string, number>} */
  const byDifficulty = {};

  for (const [slotIndex, group] of bySlot) {
    const derived = deriveSlot(group);
    if (derived.status === 'stored') producedSlots.add(slotIndex);
    for (const event of group) {
      if (event.kind === 'generated') {
        created += 1;
        if (event.attemptNo > 1) regenerationAttempts += 1;
      }
      if (event.kind === 'reviewed' && event.decision === 'pass') approvedSlots.add(slotIndex);
      if (event.kind === 'technical_reject' || event.kind === 'duplicate'
        || (event.kind === 'reviewed' && event.decision === 'reject')) {
        rejectedAttempts.add(`${slotIndex}:${event.attemptNo}`);
      }
      if (event.kind === 'failed') failedAttempts.add(`${slotIndex}:${event.attemptNo}`);
    }
  }

  for (const slotIndex of producedSlots) {
    const group = bySlot.get(slotIndex) ?? [];
    const stored = group
      .filter((event) => event.kind === 'stored')
      .sort((a, b) => a.attemptNo - b.attemptNo)[0];
    const slot = slotMap.get(slotIndex);
    const agent = slot?.agent ?? stored?.agent;
    const competencyId = slot?.competencyId ?? stored?.competencyId;
    const difficulty = slot?.difficulty ?? stored?.difficulty;
    if (!AGENTS.includes(agent)) throw new Error(`Stored slot ${slotIndex} has no valid agent.`);
    if (typeof competencyId !== 'string' || competencyId.trim() === '') {
      throw new Error(`Stored slot ${slotIndex} has no valid competency.`);
    }
    assertDifficulty(difficulty, `Stored slot ${slotIndex} difficulty`);
    byAgent[agent] = (byAgent[agent] ?? 0) + 1;
    byCompetency[competencyId] = (byCompetency[competencyId] ?? 0) + 1;
    byDifficulty[difficulty] = (byDifficulty[difficulty] ?? 0) + 1;
  }

  return {
    requested,
    created,
    approved: approvedSlots.size,
    produced: producedSlots.size,
    rejected: rejectedAttempts.size,
    failed: failedAttempts.size,
    regenerationAttempts,
    partial: producedSlots.size > 0 && producedSlots.size < requested,
    byAgent,
    byCompetency,
    byDifficulty,
  };
}
