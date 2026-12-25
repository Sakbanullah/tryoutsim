/**
 * Analytics read model (ANALYTICS_ENGINE §2–§6, API_SPECIFICATION §6): the `AnalyticsSnapshot` of
 * `GET /analytics` and the `TrendSeries` of `GET /analytics/trends`, derived on request over the
 * stored `score_result` rows of the submitted, non-deleted sessions.
 *
 * Pure over stored rows — never re-scores (ANALYTICS_ENGINE §1). Deleted history never enters: a
 * session row and its stored result are removed together (§7.4), so absent rows are excluded by
 * construction, not by a filter. The snapshot's `configId`/`configVersion`/`scoringVersion` are
 * the first comparability triple's (§6.2: one snapshot per triple; the learner area offers no
 * config filter, so the first triple names the set). Trend series gate on one triple the same way
 * (§5). Aggregate cells carry `sampleNote`
 * "butuh ≥3 sesi" whenever fewer than three sessions contribute (§3.3).
 */

import { directionOf, metricOf, MIN_TREND_SESSIONS, roundPercent } from '../domain/analytics-metrics.js';

const TESTS = /** @type {const} */ (['TWK', 'TIU', 'TKP']);
const BANDS = /** @type {const} */ (['easy', 'medium', 'hard']);
/** The per-test metric kind: TKP attainment, TWK/TIU accuracy (ANALYTICS_ENGINE §2.1). */
const TEST_METRIC = { TWK: 'accuracy', TIU: 'accuracy', TKP: 'attainment' };
const SAMPLE_NOTE = 'butuh ≥3 sesi';

/** An empty metric accumulator over one scope. */
function emptyBucket() {
  return { earned: 0, possible: 0, answeredCount: 0, correctCount: 0, sessions: new Set() };
}

/** An empty per-band accumulator map for one test (ANALYTICS_ENGINE §4.1). */
function emptyDifficultyBuckets() {
  return Object.fromEntries(BANDS.map((band) => [band, emptyBucket()]));
}

/**
 * Add one stored `byQuestion` row to an accumulator.
 * @param {ReturnType<typeof emptyBucket>} bucket
 * @param {{earned: number, maxScore: number, selected: string | null, correct: boolean | null}} row
 * @param {string} sessionId
 */
function addToBucket(bucket, row, sessionId) {
  bucket.earned += row.earned;
  bucket.possible += row.maxScore;
  bucket.answeredCount += row.selected === null ? 0 : 1;
  bucket.correctCount += row.correct === true ? 1 : 0;
  bucket.sessions.add(sessionId);
}

/**
 * Merge one stored per-test/per-competency bucket (its stored sums, never a re-derivation).
 * @param {ReturnType<typeof emptyBucket>} bucket
 * @param {{earned: number, possible: number, answeredCount: number, correctCount: number}} stored
 * @param {string} sessionId
 */
function mergeStoredBucket(bucket, stored, sessionId) {
  bucket.earned += stored.earned;
  bucket.possible += stored.possible;
  bucket.answeredCount += stored.answeredCount;
  bucket.correctCount += stored.correctCount;
  bucket.sessions.add(sessionId);
}

/** Triple key of one session's frozen rule set (ANALYTICS_ENGINE §5). */
function tripleKey(session) {
  return `${session.examConfigId}|${session.configVersion}|${session.scoringVersion}`;
}

/**
 * The full `AnalyticsSnapshot` (ANALYTICS_ENGINE §6, API_SPECIFICATION §6).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @returns {Promise<object>}
 */
export async function buildAnalyticsSnapshot(prisma, participantId = null) {
  const [sessions, competencies, deletions, answers] = await Promise.all([
    prisma.session.findMany({
      // One learner's progress only; the admin view calls this without a participant (AUD-136).
      where: { status: 'submitted', result: { isNot: null }, ...(participantId === null ? {} : { participantId }) },
      select: {
        id: true, submittedAt: true, examConfigId: true, configVersion: true, scoringVersion: true,
        result: { select: { byTestJson: true, byCompetencyJson: true, byQuestionJson: true } },
        snapshot: { select: { questionsJson: true } },
      },
      orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.competency.findMany({ select: { id: true, parentId: true, test: true } }),
    prisma.sessionDeletion.findMany({ orderBy: { deletedAt: 'desc' } }),
    // §2.3: the answer log is the median's source — answered rows only, with the time the server's
    // clock stored at write.
    prisma.answerSheet.findMany({
      where: { session: { status: 'submitted', result: { isNot: null } }, selectedOption: { not: null } },
      select: { sessionId: true, questionId: true, elapsedActiveMs: true },
    }),
  ]);
  const elapsedByQuestion = new Map(answers.map((row) => [`${row.sessionId}|${row.questionId}`, row.elapsedActiveMs]));

  /** @type {Record<string, ReturnType<typeof emptyBucket>>} */
  const byTest = Object.fromEntries(TESTS.map((test) => [test, emptyBucket()]));
  const byCompetency = new Map();
  /** @type {Record<string, Record<string, ReturnType<typeof emptyBucket>>>} */
  const byDifficulty = Object.fromEntries(TESTS.map((test) => [test, emptyDifficultyBuckets()]));
  const allElapsedMs = [];
  const tripleGroups = new Map();

  for (const session of sessions) {
    const group = tripleGroups.get(tripleKey(session)) ?? [];
    group.push(session);
    tripleGroups.set(tripleKey(session), group);
    for (const [test, stored] of Object.entries(JSON.parse(session.result.byTestJson))) {
      if (byTest[test] && stored) mergeStoredBucket(byTest[test], stored, session.id);
    }
    for (const [competencyId, stored] of Object.entries(JSON.parse(session.result.byCompetencyJson))) {
      const target = byCompetency.get(competencyId) ?? emptyBucket();
      mergeStoredBucket(target, stored, session.id);
      byCompetency.set(competencyId, target);
    }
    const byQuestion = JSON.parse(session.result.byQuestionJson);
    // §4.1 joins: the frozen roster names each question's authoring difficulty; the stored result
    // names its earned/answered outcome. byQuestion rows carry no difficulty field.
    const difficultyOf = new Map(
      (JSON.parse(session.snapshot.questionsJson) ?? []).map((q) => [q.questionId, q.difficulty ?? null]),
    );
    for (const row of byQuestion) {
      const cell = byDifficulty[row.test]?.[difficultyOf.get(row.questionId)];
      if (cell) addToBucket(cell, row, session.id);
      const elapsed = elapsedByQuestion.get(`${session.id}|${row.questionId}`);
      if (row.selected !== null && typeof elapsed === 'number') allElapsedMs.push(elapsed);
    }
  }

  // ANA-1 (§2.2): ancestors are the sum of their leaf buckets, walked one `parentId` step at a
  // time so a domain above a subdomain sums its whole subtree. Each leaf's sums are added to each
  // ancestor level exactly once, and an ancestor's session set is the union of its leaves'.
  const parentOf = new Map(competencies.map((c) => [c.id, c.parentId]));
  const testOf = new Map(competencies.map((c) => [c.id, c.test]));
  for (const [leafId, leaf] of byCompetency) {
    let parent = parentOf.get(leafId);
    while (typeof parent === 'string') {
      const target = byCompetency.get(parent) ?? emptyBucket();
      target.earned += leaf.earned;
      target.possible += leaf.possible;
      target.answeredCount += leaf.answeredCount;
      target.correctCount += leaf.correctCount;
      for (const s of leaf.sessions) target.sessions.add(s);
      byCompetency.set(parent, target);
      parent = parentOf.get(parent);
    }
  }

  const aggregate = sessions.length < MIN_TREND_SESSIONS;
  const perTest = {};
  for (const test of TESTS) {
    const bucket = byTest[test];
    perTest[test] = { metric: TEST_METRIC[test], ...metricOf(bucket), sessionCount: bucket.sessions.size, ...(aggregate ? { sampleNote: SAMPLE_NOTE } : {}) };
  }
  const perCompetency = {};
  for (const [id, bucket] of byCompetency) {
    const metric = TEST_METRIC[testOf.get(id) ?? 'TWK'];
    perCompetency[id] = { metric, ...metricOf(bucket), sessionCount: bucket.sessions.size, ...(aggregate ? { sampleNote: SAMPLE_NOTE } : {}) };
  }
  const difficulty = {};
  for (const test of TESTS) {
    difficulty[test] = Object.fromEntries(
      BANDS.map((band) => {
        const bucket = byDifficulty[test][band];
        return [band, { ...metricOf(bucket), sessionCount: bucket.sessions.size, ...(aggregate ? { sampleNote: SAMPLE_NOTE } : {}) }];
      }),
    );
  }

  // §6 `testMean`: the user's own mean per test — the reportable perTest percent, `null` when the
  // cell has none (insufficient data on every session of that test).
  const testMean = Object.fromEntries(TESTS.map((test) => [test, perTest[test].percent]));

  const versions = [...tripleGroups.values()].map((group) => ({
    configId: group[0].examConfigId,
    configVersion: group[0].configVersion,
    scoringVersion: group[0].scoringVersion,
    sessionCount: group.length,
  }));

  return {
    // The first triple's frozen values: the snapshot names the rule set its own perTest cells were
    // scored under (§6.2: one snapshot per triple; `comparability.versions` lists every one).
    configId: versions[0]?.configId ?? '',
    configVersion: versions[0]?.configVersion ?? 0,
    scoringVersion: versions[0]?.scoringVersion ?? 0,
    perTest,
    perCompetency,
    difficulty,
    responseTime: medianResponseSeconds(allElapsedMs),
    testMean,
    comparability: { mixed: versions.length > 1, versions },
    history: { deletedSessionCount: deletions.length, lastDeletionAt: deletions[0]?.deletedAt ?? null },
  };
}

/**
 * Median seconds over every answered question of the submitted set (ANALYTICS_ENGINE §2.3): only
 * `selected !== null` counts, and the statistic is the median of the per-answer active time the
 * session clock stored at write time (`AnswerSheet.elapsedActiveMs`), never recomputed from a
 * roster or a roster average.
 * @param {number[]} elapsedMs stored elapsed active times of answered questions
 * @returns {{medianSeconds: number, answeredCount: number}}
 */
function medianResponseSeconds(elapsedMs) {
  if (elapsedMs.length === 0) return { medianSeconds: 0, answeredCount: 0 };
  const sorted = [...elapsedMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return { medianSeconds: Math.round(medianMs / 1000), answeredCount: sorted.length };
}

/**
 * The per-competency `TrendSeries` (ANALYTICS_ENGINE §5, `TrendSeries` §6): one point per session
 * touching the competency, ordered oldest first; below three sessions it is `insufficient_data`
 * ("butuh ≥3 sesi"). The comparability gate is the version triple: the series plots one triple —
 * the latest-submitted session's — and never averages across triples (§5), because the learner
 * area offers no config filter.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} competencyId
 * @returns {Promise<object>} TrendSeries
 */
export async function buildTrendSeries(prisma, competencyId, participantId = null) {
  const sessions = await prisma.session.findMany({
    // One learner's trend only; the admin view passes no participant (AUD-136).
    where: { status: 'submitted', result: { isNot: null }, ...(participantId === null ? {} : { participantId }) },
    select: {
      id: true, submittedAt: true, examConfigId: true, configVersion: true, scoringVersion: true,
      result: { select: { byCompetencyJson: true } },
    },
    orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
  });
  // Leaf scope: the node's own bucket when it is a leaf, else the sum of its leaf buckets present
  // in each session (§2.2's roll-up, applied per session rather than over the whole set).
  const competencies = await prisma.competency.findMany({ select: { id: true, parentId: true } });
  const parentOf = new Map(competencies.map((c) => [c.id, c.parentId]));
  const hasChildren = new Set([...parentOf.values()].filter((p) => p !== null));
  /** @type {Set<string>} the leaf ids the competency's scope covers */
  const scope = hasChildren.has(competencyId)
    ? new Set(competencies.filter((c) => {
      let parent = c.parentId;
      while (typeof parent === 'string') {
        if (parent === competencyId) return true;
        parent = parentOf.get(parent);
      }
      return false;
    }).map((c) => c.id))
    : new Set([competencyId]);

  /** @type {{sessionId: string, finishedAt: string, percent: number | null, answeredCount: number}[]} */
  const points = [];
  const percents = [];
  for (const session of sessions) {
    const buckets = JSON.parse(session.result.byCompetencyJson);
    let earned = 0;
    let possible = 0;
    let answeredCount = 0;
    for (const id of scope) {
      const bucket = buckets[id];
      if (!bucket) continue;
      earned += bucket.earned;
      possible += bucket.possible;
      answeredCount += bucket.answeredCount;
    }
    if (possible === 0) continue;
    points.push({ sessionId: session.id, finishedAt: session.submittedAt ?? '', percent: roundPercent(earned / possible), answeredCount });
    percents.push(roundPercent(earned / possible));
  }

  if (points.length === 0) {
    return { competencyId, points: [], state: 'insufficient_data', direction: 'stable' };
  }
  const reportable = points.length >= MIN_TREND_SESSIONS;
  return {
    competencyId,
    points,
    state: reportable ? 'reportable' : 'insufficient_data',
    direction: reportable ? directionOf(percents) : 'stable',
  };
}
