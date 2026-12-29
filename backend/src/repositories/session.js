/**
 * Session aggregate: roster selection, the frozen snapshot, answer writes, the clock, submit, `/score`, `/result`,
 * review and deletion (API_SPECIFICATION §7.3–§7.7, SCORING_METHODOLOGY §7–§8.1, DATABASE_SCHEMA §2).
 *
 * The live bank is read once, at creation, to assemble the roster (PACKAGE_SPECIFICATION §4). After that a session
 * reads only its snapshot, except the two checks DATABASE_SCHEMA §1 names: PF-12 and PF-13 compare the frozen
 * snapshot with the live config/approval rows — which can only withhold a verdict, never change a score.
 * Nothing here computes a score: `domain/scoring.js` does.
 */

import { createHash, randomUUID } from 'node:crypto';
import { AppError, conflict, notFound } from '../errors.js';
import { translateDbError } from '../db/errors.js';
import { buildApprovalRef, currentApproval, evaluateApproval } from '../domain/approval.js';
import { parseJson, toScoringRules, toThresholdSet } from '../domain/exam-config.js';
import { preflight } from '../domain/preflight.js';
import { scoreSession } from '../domain/scoring.js';
import { activeNow, assessWrite, isExpired, pause, resume } from '../domain/session-clock.js';
import { assertOpen, assertSubmittable } from '../domain/session-state.js';
import { assertSubmitted as assertReviewable, buildReviewResponse, parseReviewIds } from './session-questions.js';
import { addStoredVerdict, loadScoreResult, writeScoreResult } from './score-result.js';
import { parseAssetJson } from './question.js';

/** Hard ceiling on a roster's size, so a malformed definition cannot ask for an unbounded selection. */
const MAX_ROSTER = 500;

/** The local user's identity string, recorded as approval evidence (single local user, ADR-009). */
export const LOCAL_USER = 'local-user';

/** Failures a read may report as state, not as its own error: the next submit or result call names the block. */
const READABLE_FINALISATION_BLOCKS = new Set([
  'PREFLIGHT_FAILED',
  'THRESHOLD_CONFIG_INVALID',
  'REGULATORY_PATHWAY_MISMATCH',
  'REGULATORY_YEAR_MISMATCH',
  'REGULATORY_SCOPE_UNVERIFIED',
]);

/** Pre-flight codes that are a threshold-set block (SCORING_METHODOLOGY §11.1 item 2, §5.3). */
const THRESHOLD_BLOCK_CODES = ['THRESHOLD_CONFIG_INVALID', 'THRESHOLD_NOT_INTEGER', 'THRESHOLD_EXCEEDS_MAX', 'THRESHOLDS_REQUIRE_APPROVAL'];

/**
 * Convert a stored `optionsJson`/`options_json` value to the `[{key, text}]` shape the snapshot holds.
 * @param {string} json an options array, or an object with an `options` array
 * @returns {Array<{key: string, text: string}>}
 */
function parseOptions(json) {
  const parsed = parseJson(json);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.options) ? parsed.options : [];
  return list.filter((o) => typeof o?.key === 'string' && typeof o?.text === 'string').map((o) => ({ key: o.key, text: o.text }));
}

/**
 * Eligible stock for a package definition (PACKAGE_SPECIFICATION §4.1): active, dynamically eligible, matching the
 * definition's test and — for `submateri` — its competencies.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} definition
 * @returns {Promise<object[]>} rows ordered by id, so selection starts from a stable base
 */
async function eligibleQuestions(prisma, definition) {
  const tests = definition.kind === 'full_simulation' ? ['TWK', 'TIU', 'TKP'] : [definition.test];
  const competencies = definition.competencyIds ?? null;
  return prisma.$queryRaw`
    SELECT q."id" AS "questionId", q."test", q."competencyId", q."optionsJson", q."answerKeyJson",
           q."contentVersion" AS "version", q."contentHash", q."stem", q."assetJson",
           q."difficultyAiInitial", q."provenanceJson"
    FROM "question" q
    WHERE q."lifecycle" = 'active' AND q."dynamicEligible" = 1
      AND q."test" = ANY(${tests}::text[])
      AND (${competencies === null} OR q."competencyId" = ANY(${competencies ?? []}::text[]))
    ORDER BY q."id"`;
}

/**
 * Answered-before index for one learner's set of question ids (§4.2 partition). The index is keyed by
 * participant: another learner's attempt must never make a question read as "seen" here (SEC-14).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string[]} questionIds
 * @param {string | null} participantId the session's owner, `null` for the pre-participant bucket
 * @returns {Promise<Map<string, {lastAnsweredAt: string | null, answerCount: number}>>}
 */
async function answeredHistory(prisma, questionIds, participantId = null) {
  if (questionIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT "questionId", "lastAnsweredAt", "answerCount" FROM "observed_question_history"
    WHERE "participantId" = ${participantId ?? ''} AND "questionId" = ANY(${questionIds}::text[])`;
  return new Map(rows.map((row) => [row.questionId, { lastAnsweredAt: row.lastAnsweredAt, answerCount: row.answerCount }]));
}

/**
 * Build the roster (PACKAGE_SPECIFICATION §4.2). `avoid_answered`: unseen first, then seen items least-recently
 * answered; `allow_repeat`: everything, still least-recently answered first. Ties keep the repository's id order.
 * @param {object[]} eligible
 * @param {number} required the definition's `itemCount`
 * @param {'avoid_answered' | 'allow_repeat'} policy
 * @param {Map<string, {lastAnsweredAt: string | null}>} history
 * @returns {{selected: object[], repeatCount: number}}
 */
export function selectRoster(eligible, required, policy, history) {
  const last = (q) => history.get(q.questionId)?.lastAnsweredAt ?? '';
  const unseen = () => eligible.filter((q) => !history.has(q.questionId));
  const seen = () => eligible.filter((q) => history.has(q.questionId)).sort((a, b) => (last(a) < last(b) ? -1 : last(a) > last(b) ? 1 : 0));

  // ponytail: §4.2 step 5 (difficulty mix, then created-time) is not applied — the bank has no created-time column
  // and the repository supplies a stable id order. Add it when a creation timestamp exists.
  const pool = policy === 'allow_repeat' ? [...seen(), ...unseen()] : [...unseen(), ...seen()];
  const selected = pool.slice(0, Math.min(required, MAX_ROSTER));
  return { selected, repeatCount: selected.filter((q) => history.has(q.questionId)).length };
}

/** A config a session may bind: CPNS, seed data, verified or provisional (CPNS_2026_REGULATIONS §4.2.1). */
const USABLE_CONFIG = { pathway: 'CPNS', dataProvenance: 'seed', state: { in: ['official_verified', 'provisional'] } };

/**
 * Resolve the config a new session binds (CPNS_2026_REGULATIONS §4.2.1): order 1, the version's pinned config when
 * it is still usable and its `configVersion` matches the pin; order 2, the latest usable CPNS config —
 * `official_verified` first, then `provisional`, newest version first. `legacy` rows are never candidates.
 * @param {{examConfigId?: string | null, examConfigVersion?: number | null}} version the `package_version` row
 * @returns {Promise<{config: object, resolution: 'pinned' | 'fallback' | 'resolved'}>} `fallback` when a pin
 *   exists but is no longer usable
 */
export async function resolveConfig(prisma, version) {
  const pinned = version.examConfigId
    ? await prisma.examConfig.findFirst({ where: { ...USABLE_CONFIG, id: version.examConfigId, configVersion: version.examConfigVersion } })
    : null;
  if (pinned) return { config: pinned, resolution: 'pinned' };

  const rows = await prisma.examConfig.findMany({ where: USABLE_CONFIG, orderBy: [{ configVersion: 'desc' }, { id: 'asc' }] });
  const config = rows.find((row) => row.state === 'official_verified') ?? rows[0];
  if (!config) throw conflict('session', 'no_usable_config', 'No CPNS examination configuration can back a session.');
  return { config, resolution: version.examConfigId ? 'fallback' : 'resolved' };
}

/**
 * SHA-256 over the ordered roster ids (PACKAGE_SPECIFICATION §5 `rosterHash`).
 * @param {string[]} ids
 * @returns {string} hex digest
 */
function rosterDigest(ids) {
  return createHash('sha256').update(ids.join('\n')).digest('hex');
}

/**
 * The `session_snapshot` columns for a roster (SCORING_METHODOLOGY §7). `questionsJson` also carries each question's
 * `maxScore` so `byQuestion[].maxScore` survives an edit (DATABASE_SCHEMA §2).
 * @param {object} input see `createSession`
 * @returns {object} snapshot columns, minus `sessionId`
 */
function buildSnapshot({ roster, config, basisRefs, thresholdsRow, approvalRows, packageBinding, repeatCount, attemptedBefore, durationMs, snapshotVersion }) {
  const questions = roster.map((q) => {
    const key = parseJson(q.answerKeyJson);
    const options = parseOptions(q.optionsJson);
    const assets = parseAssetJson(q.assetJson);
    return {
      questionId: q.questionId,
      questionVersion: q.version,
      contentHash: q.contentHash,
      test: q.test,
      competencyId: q.competencyId,
      optionKeys: options.map((o) => o.key),
      options,
      // The runner renders what was frozen with the session, never the live bank (§7).
      stem: q.stem,
      ...(assets === undefined ? {} : { assets }),
      difficulty: q.difficultyAiInitial,
      provenanceKind: parseJson(q.provenanceJson)?.kind ?? null,
      maxScore: key?.maxScore ?? null,
    };
  });

  return {
    snapshotVersion,
    questionsJson: JSON.stringify(questions),
    answerKeysJson: JSON.stringify(roster.map((q) => ({ questionId: q.questionId, ...parseJson(q.answerKeyJson) }))),
    configJson: JSON.stringify({
      configId: config.id,
      configVersion: config.configVersion,
      scoringVersion: config.scoringVersion,
      examYear: config.examYear,
      pathway: config.pathway,
      state: config.state,
      regulatoryBasisHash: config.regulatoryBasisHash,
      regulatoryBasis: basisRefs.map((b) => ({ tier: b.tier, pathway: b.pathway, examYear: b.examYear })),
      scoringRules: toScoringRules(config),
      notice: config.notice,
    }),
    thresholdsJson: JSON.stringify(toThresholdSet(thresholdsRow)),
    approvalJson: JSON.stringify(buildApprovalRef({ configId: config.id, configVersion: config.configVersion }, approvalRows)),
    packageBindingJson: JSON.stringify(packageBinding),
    timingJson: JSON.stringify({ mode: 'accumulated_active', durationMs, activeMsAtStart: 0, autoSubmitOnExpiry: durationMs !== null }),
    rosterJson: JSON.stringify({ repeatCount, attemptedBefore }),
    // ponytail: the taxonomy has no version column; the config's exam year stands in for it until one exists.
    taxonomyVersion: String(config.examYear),
  };
}

/**
 * Normalise a stored `session_snapshot` row to the plain shape pre-flight and scoring consume (see `scoring.js`).
 * @param {object} row `session_snapshot` row
 * @returns {object}
 */
export function normaliseSnapshot(row) {
  const config = parseJson(row.configJson) ?? {};
  const thresholds = parseJson(row.thresholdsJson);
  const approvalRef = parseJson(row.approvalJson);
  const basis = config.regulatoryBasis ?? [];
  const source = thresholds && thresholds.mode !== 'none' ? thresholds.source : null;

  return {
    snapshotVersion: row.snapshotVersion,
    taxonomyVersion: row.taxonomyVersion,
    configId: config.configId,
    configVersion: config.configVersion,
    scoringVersion: config.scoringVersion,
    examYear: config.examYear,
    pathway: config.pathway,
    state: config.state,
    regulatoryBasisHash: config.regulatoryBasisHash,
    scoringRules: config.scoringRules,
    // §5.4: a threshold whose basis is a VERIFIED-2026 instrument for this config's own pathway needs no approval.
    thresholdBasisIsAuthority: source?.tier === 'VERIFIED-2026' && source?.pathway === config.pathway,
    thresholds: thresholds?.mode === 'none' ? { mode: 'none' } : thresholds ?? null,
    thresholdMode: thresholds?.mode ?? 'none',
    questions: parseJson(row.questionsJson),
    answerKeys: parseJson(row.answerKeysJson),
    provisionalApproval: approvalRef?.approval ?? null,
    sourceApprovalRowId: approvalRef?.source?.rowId ?? null,
    packageBinding: parseJson(row.packageBindingJson),
    timing: parseJson(row.timingJson),
    basis,
  };
}

/**
 * The competency registry PF-07 needs. `competency` carries no version column, so every row is the registry.
 * @returns {Promise<Map<string, {test: string, deprecated: boolean}>>}
 */
async function taxonomyFor(prisma) {
  const rows = await prisma.competency.findMany({ select: { id: true, test: true, tier: true } });
  return new Map(rows.map((row) => [row.id, { test: row.test, deprecated: row.tier === 'DEPRECATED' }]));
}

/**
 * The tests a definition draws from: a full simulation draws all three, any other kind only its own test.
 * @param {object} definition
 * @returns {string[]}
 */
function testsOf(definition) {
  return definition.kind === 'full_simulation' ? ['TWK', 'TIU', 'TKP'] : [definition.test];
}

/**
 * Select an exact curated roster in its authored order, under the same rules the drawn roster follows
 * (PACKAGE_SPECIFICATION §4): a repeated id counts once, a question outside the definition's tests is
 * never seated, and each test the definition draws must reach its count — a short test is a shortfall
 * named after the test, never after a question id (SEC-13).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} definition the package definition
 * @param {object} config the resolved `exam_config` row
 * @param {string[]} ids the pinned ids, already truncated to the roster cap
 * @returns {Promise<{selected: object[], repeatCount: number, required: number, eligible: number, shortfall: {test: string, required: number, eligible: number}[]}>}
 */
async function selectPinnedRoster(prisma, definition, config, ids, participantId) {
  // First occurrence wins: a duplicated id may not occupy two slots (PF-00 rejects a duplicate roster).
  const uniqueIds = [...new Set(ids)];
  const rows = await prisma.$queryRaw`
    SELECT q."id" AS "questionId", q."test", q."competencyId", q."optionsJson", q."answerKeyJson",
           q."contentVersion" AS "version", q."contentHash", q."stem", q."assetJson",
           q."difficultyAiInitial", q."provenanceJson"
    FROM "question" q
    WHERE q."id" = ANY(${uniqueIds}::text[]) AND q."lifecycle" = 'active' AND q."dynamicEligible" = 1
    ORDER BY array_position(${uniqueIds}::text[], q."id")`;
  const allowed = testsOf(definition);
  const expected = definition.kind === 'full_simulation'
    ? { TWK: config.twkCount, TIU: config.tiuCount, TKP: config.tkpCount }
    : { [allowed[0]]: definition.itemCount ?? uniqueIds.length };
  // A pin outside the definition's tests is not seated, so its test cannot fill and the shortfall says so.
  const selected = rows.filter((row) => allowed.includes(row.test));
  const shortfall = [];
  for (const test of allowed) {
    const filled = selected.filter((row) => row.test === test).length;
    if (filled < (expected[test] ?? 0)) shortfall.push({ test, required: expected[test], eligible: filled });
  }
  const history = await answeredHistory(prisma, selected.map((row) => row.questionId), participantId);
  const repeatCount = selected.filter((row) => history.has(row.questionId)).length;
  return { selected, repeatCount, required: uniqueIds.length, eligible: rows.length, shortfall };
}

/**
 * The roster for one definition (PACKAGE_SPECIFICATION §4). A full simulation must be the SKD it claims to be: its
 * questions are partitioned by test and each test fills `counts[test]` from the config that backs the package. A
 * stock short in any test starts nothing (`409 shortfall`) instead of a shorter exam; a repeat under
 * `avoid_answered` is a warning, not a stop. Any other kind selects from its whole eligible set.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} definition
 * @param {object} config the resolved `exam_config` row
 * @returns {Promise<{selected: object[], repeatCount: number, required: number, eligible: number, shortfall?: {test: string, required: number, eligible: number}[]}>}
 *   `shortfall` is present only for a full simulation; it is empty when every test is filled
 */
export async function planRoster(prisma, definition, config, participantId = null) {
  if (Array.isArray(definition.questionIds) && definition.questionIds.length > 0) {
    const ids = definition.questionIds.slice(0, Math.min(definition.itemCount ?? definition.questionIds.length, MAX_ROSTER));
    return selectPinnedRoster(prisma, definition, config, ids, participantId);
  }
  const eligible = await eligibleQuestions(prisma, definition);
  const history = await answeredHistory(prisma, eligible.map((q) => q.questionId), participantId);
  const required = definition.itemCount ?? 0;
  if (definition.kind !== 'full_simulation') {
    const { selected, repeatCount } = selectRoster(eligible, required, definition.repeatPolicy, history);
    return { selected, repeatCount, required, eligible: eligible.length };
  }

  const counts = { TWK: config.twkCount, TIU: config.tiuCount, TKP: config.tkpCount };
  const selected = [];
  let repeatCount = 0;
  const shortfall = [];
  for (const test of testsOf(definition)) {
    const pool = eligible.filter((q) => q.test === test);
    const part = selectRoster(pool, counts[test], definition.repeatPolicy, history);
    if (part.selected.length < counts[test]) shortfall.push({ test, required: counts[test], eligible: pool.length });
    selected.push(...part.selected);
    repeatCount += part.repeatCount;
  }
  return { selected, repeatCount, required, eligible: eligible.length, shortfall };
}

/**
 * Create a session from a package version (POST /packages/:id/sessions, API_SPECIFICATION §7.4). `session` and
 * `session_snapshot` are written in one transaction (DB-6).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {{pkg: object, version: object}} found
 * @param {'tryout' | 'latihan'} mode
 * @param {string} nowIso server clock, ISO-8601 UTC
 * @returns {Promise<{session: object, snapshotVersion: string, configResolution: 'pinned' | 'fallback' | 'resolved'}>}
 *   see `resolveConfig`
 */
export async function createSession(prisma, { pkg, version }, mode, nowIso, participantId = null) {
  if (pkg.retiredAt !== null) throw conflict('package', 'package_retired', 'This package has been retired.');
  if (pkg.mode !== mode) throw conflict('session', 'mode_mismatch', 'The session mode must match the package mode.');

  const definition = parseJson(version.definitionJson);
  if (!definition) throw conflict('package', 'definition_unreadable', 'The package definition cannot be read.');

  // The roster follows the config the session will bind, so the config is resolved first (it is also frozen below).
  const { config, resolution: configResolution } = await resolveConfig(prisma, version);
  const plan = await planRoster(prisma, definition, config, participantId);
  if (plan.selected.length === 0) {
    throw new AppError('CONFLICT', 'No eligible question can fill this package.', {
      resource: 'package',
      reason: 'no_eligible_stock',
      shortfall: { required: plan.required, eligible: plan.eligible },
    });
  }
  if (plan.shortfall && plan.shortfall.length > 0) {
    throw new AppError('CONFLICT', 'The question bank cannot fill this simulation as configured.', {
      resource: 'package',
      reason: 'insufficient_stock',
      shortfall: plan.shortfall,
    });
  }
  const { selected, repeatCount } = plan;

  const [basisRefs, thresholdsRow, approvalRows] = await Promise.all([
    prisma.basisRef.findMany({ where: { examConfigId: config.id }, orderBy: { id: 'asc' } }),
    prisma.thresholds.findUnique({ where: { examConfigId: config.id } }),
    prisma.provisionalApproval.findMany({ where: { configId: config.id }, orderBy: { approvedByUserAt: 'desc' } }),
  ]);

  const sessionId = `ses_${randomUUID()}`;
  const rosterHash = rosterDigest(selected.map((q) => q.questionId));
  // SCORING_METHODOLOGY §8.1: a tryout's clock is the config's duration; a practice (`latihan`) session has none and
  // never expires.
  const durationMs = mode === 'tryout' && config.durationMinutes !== null ? config.durationMinutes * 60_000 : null;
  const snapshotVersion = `s1-${nowIso}-${rosterHash.slice(0, 8)}`;
  const snapshot = buildSnapshot({
    roster: selected,
    config,
    basisRefs,
    thresholdsRow,
    approvalRows,
    packageBinding: { packageId: pkg.id, packageVersion: version.version, mode, kind: definition.kind, rosterHash },
    repeatCount,
    // The plan already counted the seen items; that count is what the snapshot records (§4.3).
    attemptedBefore: repeatCount,
    durationMs,
    snapshotVersion,
  });

  try {
    const session = await prisma.$transaction(async (tx) => {
      // BUG-002: re-read the package under a row lock before writing. `retirePackage` updates this row before any
      // fixture check, so two orders are possible: a retire that commits first makes this wait, then see `retiredAt`;
      // one that begins while this transaction is open takes its lock behind the `session` insert's FOR KEY SHARE
      // parent check and waits for this commit. `FOR KEY SHARE` is the lock `session`'s foreign key takes anyway, so
      // ordinary session creation never waits on a concurrent one, and this is the transaction's only lock until
      // commit.
      const [current] = await tx.$queryRaw`SELECT "retiredAt" FROM "package" WHERE "id" = ${pkg.id} FOR KEY SHARE`;
      if (!current || current.retiredAt !== null) {
        throw conflict('package', 'package_retired', 'This package has been retired.');
      }
      const created = await tx.session.create({
        data: {
          id: sessionId,
          examConfigId: config.id,
          configVersion: config.configVersion,
          scoringVersion: config.scoringVersion,
          mode,
          packageId: pkg.id,
          packageVersion: version.version,
          rosterJson: JSON.stringify(selected.map((q) => q.questionId)),
          status: 'open',
          activeMs: 0,
          runningSince: nowIso,
          durationMs,
          startedAt: nowIso,
          submittedAt: null,
          participantId,
        },
      });
      await tx.sessionSnapshot.create({ data: { sessionId, ...snapshot } });
      return created;
    });
    return { session, snapshotVersion, configResolution };
  } catch (error) {
    if (error instanceof AppError) throw error;
    translateDbError(error, { resource: 'session', id: sessionId });
  }
}

/**
 * One session or `NOT_FOUND`.
 * @returns {Promise<object>}
 */
export async function requireSession(prisma, sessionId, participantId = null) {
  // With a participant, a foreign session is reported as missing: existence is never confirmed to another learner
  // (AUD-136). The admin surface calls this without one and sees every session.
  const session = participantId === null
    ? await prisma.session.findUnique({ where: { id: sessionId } })
    : await prisma.session.findFirst({ where: { id: sessionId, participantId } });
  if (!session) throw notFound('session', sessionId);
  return session;
}

/**
 * The session's frozen snapshot or a `409` (a session without a snapshot never legitimately started).
 * @returns {Promise<object>} normalised snapshot
 */
async function requireSnapshot(prisma, sessionId) {
  const row = await prisma.sessionSnapshot.findUnique({ where: { sessionId } });
  if (!row) throw conflict('session', 'snapshot_missing', 'This session has no frozen snapshot.');
  return normaliseSnapshot(row);
}

/**
 * Session history (GET /sessions, API_ENDPOINTS §4), newest first, with each row's stored result total.
 * @param {{mode: string | null, status: string | null, from: string | null, to: string | null, participantId?: string | null,
 *   limit?: number, offset?: number}} filter `limit` bounds the page (default 100); `offset` pages through history
 * @returns {Promise<object[]>} rows of `toSessionSummary`
 */
export async function listSessions(prisma, { mode, status, from, to, participantId = null, limit = 100, offset = 0 }) {
  return prisma.$queryRaw`
    SELECT s."id", s."mode", s."status", s."packageId", s."packageVersion", s."examConfigId", s."startedAt",
           s."submittedAt", r."totalJson"
    FROM "session" s
    LEFT JOIN "score_result" r ON r."sessionId" = s."id"
    WHERE (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
      AND (${mode}::text IS NULL OR s."mode" = ${mode}::text)
      AND (${status}::text IS NULL OR s."status" = ${status}::text)
      AND (${from}::text IS NULL OR s."startedAt" >= ${from}::text)
      AND (${to}::text IS NULL OR s."startedAt" <= ${to}::text)
    ORDER BY s."startedAt" DESC, s."id" DESC
    LIMIT ${limit}::int OFFSET ${offset}::int`;
}

/**
 * A history row (FRONTEND_DATA_CONTRACTS `SessionSummary`; `scored` is derived from the stored result, one fact in
 * one place).
 * @param {object} row
 * @returns {object}
 */
export function toSessionSummary(row) {
  const total = row.totalJson === null ? null : JSON.parse(row.totalJson);
  return {
    id: row.id,
    mode: row.mode,
    status: row.status === 'submitted' && total ? 'scored' : row.status,
    packageId: row.packageId,
    packageVersion: row.packageVersion,
    configId: row.examConfigId,
    startedAt: row.startedAt,
    submittedAt: row.submittedAt,
    totalEarned: total?.earned ?? null,
    totalPossible: total?.possible ?? null,
  };
}

/**
 * The runner payload (GET /sessions/:id): frozen content and saved answers; keys and explanations excluded
 * (API_ENDPOINTS §4). `expired` is server-computed, never decided by the client (§8.1 rule 4).
 * @returns {Promise<object>}
 */
export async function loadRunner(prisma, sessionId, nowMs, nowIso = new Date(nowMs).toISOString()) {
  let session = await requireSession(prisma, sessionId);
  // AUD-103 (TS-02): a reload after the deadline must show the result, not an open session with a clock past 0.
  // The finalisation is the same submit path; the row is read again because it now carries the submitted status.
  if (session.status === 'open' && isExpired(session, session.durationMs, nowMs)) {
    try {
      await submitSession(prisma, sessionId, null, nowMs, nowIso);
    } catch (error) {
      // A read must not fail because finalisation was refused: a blocking pre-flight keeps the session open and the
      // result/submit call reports the block; a concurrent reload that lost the claim re-reads the submitted row.
      const readable = error instanceof AppError &&
        (READABLE_FINALISATION_BLOCKS.has(error.code) ||
          (error.code === 'CONFLICT' && /** @type {any} */ (error.details)?.reason === 'already_submitted'));
      if (!readable) throw error;
    }
    session = await requireSession(prisma, sessionId);
  }
  const snapshot = await requireSnapshot(prisma, sessionId);
  const answers = await prisma.answerSheet.findMany({ where: { sessionId } });
  const answerById = new Map(answers.map((a) => [a.questionId, a]));

  return {
    sessionId,
    configId: session.examConfigId,
    mode: session.mode,
    status: session.status,
    durationMs: session.durationMs,
    activeMs: activeNow(session, nowMs),
    runningSince: session.runningSince,
    expired: isExpired(session, session.durationMs, nowMs),
    questions: (snapshot.questions ?? []).map((q) => {
      const saved = answerById.get(q.questionId);
      return {
        questionId: q.questionId,
        test: q.test,
        competencyId: q.competencyId,
        options: (q.options ?? []).map((option, index) => ({
          ...option,
          ...(q.assets?.optionAssets?.[index] ? { asset: q.assets.optionAssets[index] } : {}),
        })),
        stem: q.stem,
        ...(q.assets?.stemAsset ? { assets: { stemAsset: q.assets.stemAsset } } : {}),
        assets: q.assets,
        difficulty: q.difficulty,
        provenanceKind: q.provenanceKind,
        selected: saved?.selectedOption ?? null,
        flagged: saved ? saved.flagged === 1 : false,
        elapsedActiveMs: saved?.elapsedActiveMs ?? 0,
      };
    }),
  };
}

/**
 * Autosave one answer, its flag and the clock in one write (PATCH /sessions/:id/answers, API_SPECIFICATION §7.5).
 * The write also pauses the clock (§8.1 rule 2), so an answer is never stored without its time.
 * @param {{questionId: string, selected: string | null, flagged: boolean}} input `elapsedActiveMs` in the body is
 *   accepted for §7.5 shape compatibility but ignored: the stored time is this server's clock reading
 * @returns {Promise<{savedAt: string, activeMs: number, expired: boolean}>}
 */
export async function saveAnswer(prisma, sessionId, input, nowMs, nowIso) {
  const session = await requireSession(prisma, sessionId);
  assertOpen(session);
  if (assessWrite(session, session.durationMs, nowMs).expired) {
    throw conflict('session', 'session_expired', 'The session has reached its time limit.');
  }

  const snapshot = await requireSnapshot(prisma, sessionId);
  assertRosterAnswers(snapshot, [input]);
  /** @type {number} */
  let activeMs = 0;

  try {
    await prisma.$transaction(async (tx) => {
      // The clock is recomputed from the row this transaction holds, never from the pre-transaction read: two
      // autosaves must not both write a value computed from the same older one (AUD-131). `GREATEST` also keeps
      // `activeMs` non-decreasing if requests arrive out of order.
      const [held] = await tx.$queryRaw`
        SELECT "status", "activeMs", "runningSince" FROM "session" WHERE "id" = ${sessionId} FOR UPDATE`;
      if (!held) throw notFound('session', sessionId);
      assertOpen(/** @type {{status: string}} */ (held));
      const current = { ...session, activeMs: held.activeMs, runningSince: held.runningSince };
      if (assessWrite(current, session.durationMs, nowMs).expired) {
        throw conflict('session', 'session_expired', 'The session has reached its time limit.');
      }
      // The request body's `elapsedActiveMs` is client-supplied and not trusted: §7.5 defines the stored value as the
      // question's cumulative active time from the session clock, which only this server computes (§8.1 rule 2).
      activeMs = Math.max(held.activeMs, activeNow(current, nowMs));
      const answer = {
        selectedOption: input.selected,
        answerTimestampMs: activeMs,
        elapsedActiveMs: activeMs,
        flagged: input.flagged ? 1 : 0,
      };
      await tx.answerSheet.upsert({
        where: { sessionId_questionId: { sessionId, questionId: input.questionId } },
        create: { sessionId, questionId: input.questionId, ...answer },
        update: answer,
      });
      const updated = await tx.session.updateMany({ where: { id: sessionId, status: 'open' }, data: { activeMs, runningSince: null } });
      if (updated.count === 0) assertOpen(await requireSession(tx, sessionId));
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    translateDbError(error, { resource: 'session', id: sessionId });
  }

  return { savedAt: nowIso, activeMs, expired: isExpired({ activeMs, runningSince: null }, session.durationMs, nowMs) };
}

/**
 * Persist the active time and clear `runningSince` (POST /sessions/:id/pause). Idempotent while open.
 * @returns {Promise<{activeMs: number, runningSince: null}>}
 */
export async function pauseSession(prisma, sessionId, nowMs) {
  const session = await requireSession(prisma, sessionId);
  assertOpen(session);
  const next = pause(session, nowMs);
  const updated = await prisma.session.updateMany({ where: { id: sessionId, status: 'open' }, data: next });
  if (updated.count === 0) assertOpen(await requireSession(prisma, sessionId));
  return next;
}

/**
 * Re-arm the clock, or report expiry (POST /sessions/:id/resume, §8.1 rules 3–4).
 *
 * AUD-103 (TS-02): rule 4 makes the server submit an expired session "with the answers already saved", and the
 * client must never decide this. Resume is where expiry is evaluated, so it is where the submission happens —
 * the session is scored, and its result is returned with the `expired` flag so the client can show it.
 * @returns {Promise<{activeMs: number, runningSince: string | null, expired: boolean, result: object | null}>}
 */
export async function resumeSession(prisma, sessionId, nowMs, nowIso) {
  const session = await requireSession(prisma, sessionId);
  assertOpen(session);
  const next = resume(session, session.durationMs, nowMs, nowIso);
  if (next.expired) {
    const result = await submitSession(prisma, sessionId, null, nowMs, nowIso);
    return { activeMs: next.activeMs, runningSince: next.runningSince, expired: true, result };
  }
  const data = { activeMs: next.activeMs, runningSince: next.runningSince };
  const updated = await prisma.session.updateMany({ where: { id: sessionId, status: 'open' }, data });
  if (updated.count === 0) assertOpen(await requireSession(prisma, sessionId));
  return { ...data, expired: next.expired, result: null };
}

/**
 * Pre-flight and score the frozen snapshot, then assemble the full `ScoreResult` (§2.2/§5) — `timing` and
 * `scoredAt` included, computed once here and never again. Shared by submit and `/score`; a blocking pre-flight
 * failure writes nothing (API_SPECIFICATION §7.3). PF-12/PF-13 read the live config and approval rows
 * (DATABASE_SCHEMA §1).
 * @param {{questionId: string, selected: string | null}[]} sheets
 * @param {number} nowMs server clock, for the evidence-only `timing` block
 * @param {string} nowIso server clock, ISO-8601 UTC, recorded as `scoredAt`
 * @returns {Promise<object>} the `ScoreResult`, not yet stored
 */
async function scoreOnce(prisma, session, sheets, nowMs, nowIso) {
  const snapshot = await requireSnapshot(prisma, session.id);
  const [taxonomy, liveConfig, liveThresholds, approvalRows] = await Promise.all([
    taxonomyFor(prisma),
    prisma.examConfig.findUnique({ where: { id: session.examConfigId } }),
    prisma.thresholds.findUnique({ where: { examConfigId: session.examConfigId } }),
    prisma.provisionalApproval.findMany({ where: { configId: session.examConfigId }, orderBy: { approvedByUserAt: 'desc' } }),
  ]);

  const outcome = preflight({
    snapshot,
    // PF-12 reads the config's own `BasisRef[]`, frozen into the snapshot (SCORING_METHODOLOGY §6.7). Synthesising
    // one from the live config would drop every other basis and turn a mismatch into a false pass.
    basisRefs: snapshot.basis,
    sheets,
    taxonomy,
    liveConfig: { pathway: liveConfig?.pathway, examYear: liveConfig?.examYear },
    thresholdsForDiff: { approved: snapshot.thresholds, current: toThresholdSet(liveThresholds) },
  });
  if (!outcome.ok) throw blockingError(outcome);

  const result = scoreSession({ session: { id: session.id }, snapshot, sheets: outcome.sheets });

  // PF-13 was decided inside pre-flight from the frozen approval; a re-score sees the current approval instead
  // (SCORING_METHODOLOGY §11 "lapsed but config unchanged").
  const approval = currentApproval({ configId: snapshot.configId, configVersion: snapshot.configVersion }, approvalRows)
    ?? snapshot.provisionalApproval;
  const decision = evaluateApproval({
    thresholds: { mode: snapshot.thresholdMode },
    approval,
    frozen: { configId: snapshot.configId, configVersion: snapshot.configVersion, scoringVersion: snapshot.scoringVersion, regulatoryBasisHash: snapshot.regulatoryBasisHash },
    live: { configId: liveConfig?.id, configVersion: liveConfig?.configVersion, scoringVersion: liveConfig?.scoringVersion, regulatoryBasisHash: liveConfig?.regulatoryBasisHash },
    thresholdsForDiff: { approved: snapshot.thresholds, current: toThresholdSet(liveThresholds) },
  });

  // §5.6: the score is always stored; `approval` is present iff a verdict was authorized; the threshold evaluation
  // travels as `verdict`, distinct from the score, so `verdict: null` ⟺ no verdict possible.
  const stored = {
    ...result,
    approval: decision.approval,
    verdict: decision.verdictAllowed ? result.thresholds : null,
    withheld: decision.withheld,
    // §5 `timing` and `packageBinding`: evidence only, never a scoring input.
    timing: { activeMs: activeNow(session, nowMs), durationMs: session.durationMs },
    packageBinding: snapshot.packageBinding,
    // AUD-88: stored with the row, so no read path has to reconstruct the payload's shape.
    scoredAt: nowIso,
  };
  return stored;
}

/**
 * Score the frozen snapshot and store the result (write-once). A blocking pre-flight failure throws and writes
 * nothing.
 * @returns {Promise<object>} the `ScoreResult` as computed
 */
async function scoreAndStore(prisma, session, sheets, nowMs, nowIso) {
  const result = await scoreOnce(prisma, session, sheets, nowMs, nowIso);
  await writeScoreResult(prisma, { sessionId: session.id, result });
  return result;
}

/** The score fields of a result, as canonical JSON: equal strings ⟺ equal scoring (API_SPECIFICATION §7.3). */
export function scoreFingerprint(result) {
  const { total, byTest, byCompetency, byQuestion, thresholds, snapshotVersion } = result;
  return JSON.stringify({ snapshotVersion, total, byTest, byCompetency, byQuestion, thresholds });
}

/**
 * The ranked blocking error of a failed pre-flight (SCORING_METHODOLOGY §11.1): regulatory scope (1) →
 * `THRESHOLD_CONFIG_INVALID` (2) → `PREFLIGHT_FAILED` (3). Every failure is listed whatever code wins.
 * @returns {AppError}
 */
export function blockingError({ errors }) {
  const codes = errors.map((e) => e.code);
  const regulatory = codes.filter((code) => code.startsWith('REGULATORY_'));
  if (regulatory.length > 0) {
    return new AppError(regulatory[0], 'The regulatory scope of this configuration does not match its frozen snapshot.', {
      errors,
      changed: regulatory.map((code) => ({ field: 'regulatoryBasis', approved: null, current: code })),
    });
  }
  if (codes.some((code) => THRESHOLD_BLOCK_CODES.includes(code))) {
    return new AppError('THRESHOLD_CONFIG_INVALID', 'The threshold configuration of this session is not usable.', {
      errors,
      changed: errors.filter((e) => THRESHOLD_BLOCK_CODES.includes(e.code)).map((e) => ({ field: 'thresholds', approved: null, current: e.code })),
      thresholds: null,
    });
  }
  return new AppError('PREFLIGHT_FAILED', 'This session cannot be scored; nothing was recorded.', { errors });
}

/**
 * Record the submitted answers in the derived repeat index (`observed_question_history`, DATABASE_SCHEMA
 * "rebuilt on demand"). Only a non-blank selection counts as an answer; the table has one row per question and no
 * score content. Called inside the submit transaction so the index moves with the result (AUD-119).
 * @param {any} tx
 * @param {{questionId: string, selectedOption: string | null}[]} rows the session's final `answer_sheet`
 * @param {string} answeredAtIso
 */
async function recordAnsweredHistory(tx, rows) {
  const answered = rows.filter((row) => row.selectedOption !== null).map((row) => row.questionId);
  if (answered.length === 0) return;
  // Derived, not incremented (DATABASE_SCHEMA "rebuilt on demand"): the row is recomputed from every submitted
  // answer sheet, so a retried or repeated finalisation cannot inflate the count (AUD-119).
  await tx.$executeRaw`
    INSERT INTO "observed_question_history" ("participantId", "questionId", "lastAnsweredAt", "answerCount")
    SELECT coalesce(s."participantId", ''), a."questionId", max(s."submittedAt"), count(*)::int
    FROM "answer_sheet" a
    JOIN "session" s ON s."id" = a."sessionId"
    WHERE a."questionId" IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(answered)}::jsonb))
      AND a."selectedOption" IS NOT NULL
      AND s."status" = 'submitted'
    GROUP BY 1, a."questionId"
    ON CONFLICT ("participantId", "questionId") DO UPDATE SET
      "lastAnsweredAt" = EXCLUDED."lastAnsweredAt",
      "answerCount" = EXCLUDED."answerCount"
  `;
}

/**
 * Submit: score the stored answers, then freeze the session (`open → submitted`).
 * @param {{questionId: string, selected: string | null}[]} [overrideSheets] `POST /sessions/:id/submit` may carry the
 *   final answer set; absent, the stored answers are scored
 * @returns {Promise<object>} the stored `ScoreResult`
 */
export async function submitSession(prisma, sessionId, overrideSheets, nowMs, nowIso) {
  const session = await requireSession(prisma, sessionId);
  assertSubmittable(session);
  const snapshot = await requireSnapshot(prisma, sessionId);
  const override = overrideSheets ?? [];

  let stored;
  try {
    // TS-01: claim, read, score and store are one unit. A losing submit rolls back before it writes anything, so the
    // stored result is always the one of the submit that won the claim (SCORING_METHODOLOGY §7).
    stored = await prisma.$transaction(async (tx) => {
      // Rows, not statements: the claim below keeps TS-01's guarantee synchronously. `answer_sheet_guard` (T-12)
      // refuses every answer write once the parent leaves `open`, so the final sheet is written while the claim
      // still reads `open`, and the claim comes last — AUD-101 needs that order. This `FOR UPDATE` is the lock that
      // holds the other submit at bay until that claim commits; the app role may read the row but may not update `id`.
      const held = await tx.$queryRaw`SELECT "status" FROM "session" WHERE "id" = ${sessionId} FOR UPDATE`;
      if (held.length === 0) throw notFound('session', sessionId);

      // Read inside the transaction: every other writer of this session waits on the row lock taken above, so this
      // read and the writes below see a stable sheet.
      const existing = await tx.answerSheet.findMany({ where: { sessionId } });
      const claimedMs = activeNow(session, nowMs);
      const claimedAt = { activeMs: claimedMs, runningSince: null };

      // AUD-101: the body's answers are the final ones, so they are written to `answer_sheet` — not only scored from
      // memory — before scoring. Re-score and review read this table, so it has to hold the answers the result was
      // built from. A body carries the answers the client last saw, not necessarily every question (§7.3 "a blank
      // never earns credit"): an id with no row yet is inserted, an existing row updated, and the set is completed
      // because PF-01 needs one row per roster question. The clock is this server's reading, as on autosave (§8.1
      // rule 2); `flagged` is the client's, defaulting to the stored flag when the body omits it.
      const storedFlags = new Map(existing.map((row) => [row.questionId, row.flagged === 1]));
      // AUD-102: the body's ids and options are checked against the frozen roster before any write, the same rule as
      // `saveAnswer`, so a refused body leaves the session open with nothing written. A question sent twice is also
      // a refusal here; PF-02 stays what catches a duplicated *stored* row.
      assertRosterAnswers(snapshot, override, { detectDuplicates: true });

      // AUD-103 (TS-02): past the deadline the body has no authority — the session was auto-submitted with the
      // answers already saved, so a submit that arrives late (or a click after the timer reached 0) scores only
      // what was stored. `claimedMs` is still the full active time, which is at or past the duration: evidence.
      const late = isExpired(session, session.durationMs, nowMs);
      const finalOverride = late ? [] : override;
      for (const answer of finalOverride) {
        const flagged = answer.flagged ?? storedFlags.get(answer.questionId) ?? false;
        const row = {
          selectedOption: answer.selected,
          answerTimestampMs: claimedMs,
          elapsedActiveMs: claimedMs,
          flagged: flagged ? 1 : 0,
        };
        await tx.answerSheet.upsert({
          where: { sessionId_questionId: { sessionId, questionId: answer.questionId } },
          create: { sessionId, questionId: answer.questionId, ...row },
          update: row,
        });
      }
      // Last: the row is ours, so this claim cannot lose, and it is the statement that makes the answer sheet
      // immutable to every other writer. `updateMany` keeps the open-only guard.
      const claimed = await tx.session.updateMany({
        where: { id: sessionId, status: 'open' },
        data: { status: 'submitted', submittedAt: nowIso, ...claimedAt },
      });
      if (claimed.count === 0) assertSubmittable(await requireSession(tx, sessionId));

      // Score the persisted rows, so the result and every later read come from one source.
      const rows = await tx.answerSheet.findMany({ where: { sessionId } });
      const sheets = completeSheets(snapshot, rows.map(toSheet));
      // The repeat selector reads this index; write it in the same transaction as the answers it counts.
      await recordAnsweredHistory(tx, rows);
      // PF-12/PF-13 read the live config/approval through the same transaction.
      const result = await scoreOnce(tx, session, sheets, nowMs, nowIso);
      await writeScoreResult(tx, { sessionId: session.id, result });
      return result;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    translateDbError(error, { resource: 'session', id: sessionId });
  }
  return pickResult(stored, stored.verdict);
}

/**
 * Re-score a submitted session (POST /sessions/:id/score, API_SPECIFICATION §7.3). A stored result with a verdict is
 * returned unchanged (idempotency row). A stored result whose `verdict` is `null` is re-scored on its frozen
 * snapshot to add a verdict only: every score field must come out identical, else `409 verdict_only_change_forbidden`
 * (SCORING_METHODOLOGY §7). A session without a result is scored and stored — the path after a pre-flight abort.
 * @returns {Promise<object>}
 */
export async function rescoreSession(prisma, sessionId, nowMs, nowIso) {
  const session = await requireSession(prisma, sessionId);
  if (session.status !== 'submitted') {
    throw conflict('session', session.status === 'open' ? 'not_submitted' : 'not_resubmittable', 'Only a submitted session can be scored.');
  }
  const stored = await loadScoreResult(prisma, sessionId);
  // A blank is stored as a missing row, so both paths complete the sheet set the same way submit does (PF-01).
  const sheets = completeSheets(await requireSnapshot(prisma, sessionId), await storedSheets(prisma, sessionId));
  if (stored === null) {
    const scored = await scoreAndStore(prisma, session, sheets, nowMs, nowIso);
    const row = await loadScoreResult(prisma, sessionId);
    // A concurrent submit may have written first; the stored row wins.
    return row ? pickResult(row.result, row.verdict) : pickResult(scored, scored.verdict);
  }
  if (stored.verdict !== null) return pickResult(stored.result, stored.verdict);

  const fresh = await scoreOnce(prisma, session, sheets, nowMs, nowIso);
  if (scoreFingerprint(fresh) !== scoreFingerprint(stored.result)) {
    throw conflict('session', 'verdict_only_change_forbidden', 'A stored result may only gain its verdict; its score cannot change.');
  }
  // A verdict-only condition (`withheld` other than null) is reported, not written: there is no verdict to add.
  if (fresh.verdict !== null) await addStoredVerdict(prisma, { sessionId, verdict: fresh.verdict, approval: fresh.approval, withheld: fresh.withheld });
  const row = await loadScoreResult(prisma, sessionId);
  return pickResult(row.result, row.verdict);
}

/** The stored answers of a session as pre-flight/scoring sheets. */
async function storedSheets(prisma, sessionId) {
  return (await prisma.answerSheet.findMany({ where: { sessionId } })).map(toSheet);
}

/**
 * Refuse answers whose question is not in the frozen roster or whose option is not one that question offers — the
 * boundary check `saveAnswer` has always made, and the one a submit body must make before it is written (AUD-102).
 * `detectDuplicates` is on for a submit body, where one question may arrive twice; PF-02 must not be what finds it.
 * @param {object} snapshot normalised snapshot
 * @param {{questionId: string, selected: string | null}[]} answers
 * @param {{detectDuplicates?: boolean}} [options]
 * @throws {AppError} `VALIDATION_FAILED` 400, rules `membership` / `enum` / `duplicate`
 */
function assertRosterAnswers(snapshot, answers, { detectDuplicates = false } = {}) {
  const roster = new Map((snapshot.questions ?? []).map((question) => [question.questionId, question]));
  const seen = new Set();
  const fields = [];
  for (const answer of answers) {
    const question = roster.get(answer.questionId);
    if (!question) {
      fields.push({ path: 'questionId', message: 'questionId must belong to this session.', rule: 'membership' });
    } else if (answer.selected !== null && !(question.optionKeys ?? []).includes(answer.selected)) {
      fields.push({ path: 'selected', message: 'selected must be one of the question options.', rule: 'enum' });
    }
    if (detectDuplicates && seen.has(answer.questionId)) {
      fields.push({ path: 'questionId', message: 'questionId appears more than once.', rule: 'duplicate' });
    }
    seen.add(answer.questionId);
  }
  if (fields.length > 0) throw new AppError('VALIDATION_FAILED', 'One or more fields are invalid.', { fields });
}

/**
 * Every roster question exactly once (PF-01, SCORING_METHODOLOGY §6). A question the user left untouched has no
 * `answer_sheet` row at all, so submitting without an explicit answer set fills in `selected: null` — a blank that
 * never earns credit (invariant 11) — instead of failing `SHEET_COUNT_MISMATCH`. Duplicate rows are passed through
 * untouched so PF-02 still reports them; this only adds missing ids.
 * @param {object} snapshot normalised snapshot
 * @param {{questionId: string, selected: string | null}[]} stored
 * @returns {{questionId: string, selected: string | null}[]}
 */
function completeSheets(snapshot, stored) {
  const present = new Set(stored.map((sheet) => sheet.questionId));
  const missing = (snapshot.questions ?? [])
    .filter((question) => !present.has(question.questionId))
    .map((question) => ({ questionId: question.questionId, selected: null }));
  return [...stored, ...missing];
}

/**
 * The `ScoreResult` wire shape (API_SPECIFICATION §5): the stored row's fields verbatim plus `verdict` — the stored
 * threshold evaluation, else `null`. `withheld` is part of the stored payload; nothing is projected here.
 * @param {object} result `loadScoreResult().result`
 * @param {object | null} verdict the stored `verdictJson`, decoded
 * @returns {object}
 */
function pickResult(result, verdict) {
  return { ...result, verdict };
}

/**
 * An `answer_sheet` row as the pre-flight/scoring `AnswerSheet` (SCORING_METHODOLOGY §2.2).
 * @param {object} row
 * @returns {{questionId: string, selected: string | null}}
 */
export function toSheet(row) {
  return { questionId: row.questionId, selected: row.selectedOption };
}

/**
 * `GET /sessions/:id/result`: the stored `ScoreResult`, never recomputed (DATABASE_SCHEMA §2).
 * @returns {Promise<object>}
 */
export async function loadResult(prisma, sessionId) {
  await requireSession(prisma, sessionId);
  const stored = await loadScoreResult(prisma, sessionId);
  if (!stored) throw conflict('session', 'not_scored', 'This session has no stored result yet. Submit it or call /score.');
  return pickResult(stored.result, stored.verdict);
}

/**
 * `GET /sessions/:id/questions?ids=` (API_SPECIFICATION §7.7), assembled by the pinned `session-questions` module.
 * @returns {Promise<object>}
 */
export async function loadReview(prisma, sessionId, rawIds) {
  const session = await requireSession(prisma, sessionId);
  const snapshot = await requireSnapshot(prisma, sessionId);
  const ids = parseReviewIds(rawIds, JSON.parse(session.rosterJson));
  assertReviewable(session);

  const stored = await loadScoreResult(prisma, sessionId);
  if (!stored) throw conflict('session', 'not_scored', 'This session has no stored result yet.');
  const scoredById = new Map(stored.result.byQuestion.map((row) => [row.questionId, row]));
  const frozenById = new Map((snapshot.questions ?? []).map((q) => [q.questionId, q]));
  const keyById = new Map((snapshot.answerKeys ?? []).map((k) => [k.questionId, k]));
  const latest = await prisma.question.findMany({ where: { id: { in: ids } } });
  const latestById = new Map(latest.map((q) => [q.id, q]));

  return buildReviewResponse(sessionId, ids, (id) => ({
    frozen: frozenById.get(id),
    frozenKey: keyById.get(id),
    scored: scoredById.get(id),
    latest: latestById.get(id) ?? null,
  }));
}

/**
 * `GET /sessions/:id/deletion-impact` (API_ENDPOINTS §5, ANALYTICS_ENGINE §7.6): the consequences shown before the
 * confirm step, in plain language.
 * @returns {Promise<{derivedChanges: string[], sessionsAffected: number}>}
 */
export async function deletionImpact(prisma, sessionId) {
  const session = await requireSession(prisma, sessionId);
  const stored = await loadScoreResult(prisma, sessionId);
  const derivedChanges = stored
    ? [
      'Hasil sesi ini keluar dari riwayat dan analisis, dan aplikasi tidak dapat memulihkannya.',
      'Tren, konsistensi, atau kelemahan yang memakai sesi ini berubah atau hilang.',
      'Tingkat kesulitan empiris soal yang dijawab di sini dapat kembali menjadi "belum cukup data".',
      'Sesi lain tidak terpengaruh; cadangan yang dibuat sebelumnya mungkin masih memuat data sebelum penghapusan.',
      'Catatan tanpa isi bahwa sesi ini pernah ada tetap disimpan.',
    ]
    : ['Sesi ini belum dinilai, jadi tidak memberi kontribusi analitik; hanya catatan riwayatnya yang dihapus.',
      'Catatan tanpa isi bahwa sesi ini pernah ada tetap disimpan.'];
  return { derivedChanges, sessionsAffected: 1 };
}

/**
 * Delete one session through the only permitted path, `tryoutsim.delete_session` (DATABASE_SCHEMA §2 D-1). The runtime
 * role holds no DELETE on the session family; no raw DELETE is ever issued here.
 * @returns {Promise<boolean>} false when no such session exists (mapped to `404` with nothing more)
 */
export async function deleteSession(prisma, sessionId) {
  const [row] = await prisma.$queryRaw`SELECT tryoutsim.delete_session(${sessionId}) AS "deleted"`;
  return row?.deleted === true;
}
