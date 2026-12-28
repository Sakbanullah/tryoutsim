/**
 * Analytics read model (ANALYTICS_ENGINE §2–§6, API_SPECIFICATION §6): the `AnalyticsSnapshot` of
 * `GET /analytics` and the `TrendSeries` of `GET /analytics/trends`, aggregated in SQL over the
 * stored `score_result` rows of the submitted, non-deleted sessions.
 *
 * Pure over stored rows — never re-scores (ANALYTICS_ENGINE §1). Deleted history never enters: a
 * session row and its stored result are removed together (§7.4), so absent rows are excluded by
 * construction, not by a filter. The snapshot's `configId`/`configVersion`/`scoringVersion` are
 * the first comparability triple's, and **every** metric query is scoped to that same triple, so
 * no cell averages across incompatible rule sets (§5–§6.2). `comparability.versions` still lists
 * every triple with its session count. The learner area offers no config filter, so the first
 * triple names the snapshot. Trend series gate on one triple the same way (§5). Aggregate cells carry `sampleNote`
 * "butuh ≥3 sesi" whenever fewer than three sessions contribute (§3.3).
 *
 * The sums are computed by PostgreSQL (AUD-10): one request reads the stored JSON aggregates and
 * the answer times through indexed joins, never the whole history into process memory, so the cost
 * stays a bounded scan and the response cannot grow with the learner's lifetime row count.
 */

import { directionOf, metricOf, MIN_TREND_SESSIONS, roundPercent } from '../domain/analytics-metrics.js';

const TESTS = /** @type {const} */ (['TWK', 'TIU', 'TKP']);
const BANDS = /** @type {const} */ (['easy', 'medium', 'hard']);
/** The per-test metric kind: TKP attainment, TWK/TIU accuracy (ANALYTICS_ENGINE §2.1). */
const TEST_METRIC = { TWK: 'accuracy', TIU: 'accuracy', TKP: 'attainment' };
const SAMPLE_NOTE = 'butuh ≥3 sesi';

/**
 * The full `AnalyticsSnapshot` (ANALYTICS_ENGINE §6, API_SPECIFICATION §6).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string | null} participantId one learner's progress, or `null` for the admin view
 * @returns {Promise<object>}
 */
export async function buildAnalyticsSnapshot(prisma, participantId = null) {
  // §5–§6.2: one snapshot per (configId, configVersion, scoringVersion) triple. Every metric query
  // is scoped to the first triple, the one this snapshot's configId/configVersion/scoringVersion
  // name; merging all triples here was how TWK percentages mixed incompatible rule sets.
  const versions = await prisma.$queryRaw`
    SELECT s."examConfigId" AS "configId", s."configVersion" AS "configVersion",
           s."scoringVersion" AS "scoringVersion", count(*)::int AS "sessionCount"
    FROM "session" s
    JOIN "score_result" r ON r."sessionId" = s.id
    WHERE s.status = 'submitted'
      AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
    GROUP BY 1, 2, 3
    ORDER BY min(s."submittedAt") ASC, min(s.id) ASC
  `;
  const scope = versions[0] ?? null;
  const scopeConfigId = scope?.configId ?? null;
  const scopeConfigVersion = Number(scope?.configVersion ?? 0);
  const scopeScoringVersion = Number(scope?.scoringVersion ?? 0);
  const totalSessions = Number(scope?.sessionCount ?? 0);
  const aggregate = totalSessions < MIN_TREND_SESSIONS;

  // Every query aggregates in the database and returns a handful of rows; the JSON blobs are
  // expanded there, never transferred (AUD-10).
  const [perTestRows, perCompetencyRows, difficultyRows, response, deletions, competencies] = await Promise.all([
    prisma.$queryRaw`
      SELECT e.key AS test,
             sum((e.value->>'earned')::int)::int AS earned,
             sum((e.value->>'possible')::int)::int AS possible,
             sum((e.value->>'answeredCount')::int)::int AS "answeredCount",
             sum((e.value->>'correctCount')::int)::int AS "correctCount",
             count(DISTINCT s.id)::int AS "sessionCount"
      FROM "session" s
      JOIN "score_result" r ON r."sessionId" = s.id
      CROSS JOIN LATERAL jsonb_each(r."byTestJson"::jsonb) e
      WHERE s.status = 'submitted'
        AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
        AND (${scopeConfigId}::text IS NULL OR (s."examConfigId", s."configVersion", s."scoringVersion") = (${scopeConfigId}::text, ${scopeConfigVersion}, ${scopeScoringVersion}))
      GROUP BY e.key
    `,
    // A leaf's sums reach each ancestor once; `count(DISTINCT s.id)` keeps the ancestor's session
    // set the union of its leaves' (ANA-1, §2.2).
    prisma.$queryRaw`
      WITH RECURSIVE ancestry AS (
        SELECT id AS leaf, id AS node FROM "competency"
        UNION ALL
        SELECT a.leaf, c."parentId"
        FROM ancestry a JOIN "competency" c ON c.id = a.node
        WHERE c."parentId" IS NOT NULL
      )
      SELECT a.node AS id,
             sum((e.value->>'earned')::int)::int AS earned,
             sum((e.value->>'possible')::int)::int AS possible,
             sum((e.value->>'answeredCount')::int)::int AS "answeredCount",
             sum((e.value->>'correctCount')::int)::int AS "correctCount",
             count(DISTINCT s.id)::int AS "sessionCount"
      FROM "session" s
      JOIN "score_result" r ON r."sessionId" = s.id
      CROSS JOIN LATERAL jsonb_each(r."byCompetencyJson"::jsonb) e
      JOIN ancestry a ON a.leaf = e.key
      WHERE s.status = 'submitted'
        AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
        AND (${scopeConfigId}::text IS NULL OR (s."examConfigId", s."configVersion", s."scoringVersion") = (${scopeConfigId}::text, ${scopeConfigVersion}, ${scopeScoringVersion}))
      GROUP BY a.node
    `,
    // §4.1 joins: the frozen roster names each question's authoring difficulty; the stored result
    // names its earned/answered outcome. `byQuestion` rows carry no difficulty field.
    prisma.$queryRaw`
      SELECT q->>'test' AS test, qd.band AS band,
             sum((q->>'earned')::int)::int AS earned,
             sum((q->>'maxScore')::int)::int AS possible,
             sum(CASE WHEN q->>'selected' IS NULL THEN 0 ELSE 1 END)::int AS "answeredCount",
             sum(CASE WHEN (q->>'correct')::boolean THEN 1 ELSE 0 END)::int AS "correctCount",
             count(DISTINCT s.id)::int AS "sessionCount"
      FROM "session" s
      JOIN "score_result" r ON r."sessionId" = s.id
      JOIN "session_snapshot" sn ON sn."sessionId" = s.id
      CROSS JOIN LATERAL jsonb_array_elements(r."byQuestionJson"::jsonb) q
      JOIN LATERAL (
        SELECT qq->>'difficulty' AS band
        FROM jsonb_array_elements(sn."questionsJson"::jsonb) qq
        WHERE qq->>'questionId' = q->>'questionId'
      ) qd ON TRUE
      WHERE s.status = 'submitted'
        AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
        AND (${scopeConfigId}::text IS NULL OR (s."examConfigId", s."configVersion", s."scoringVersion") = (${scopeConfigId}::text, ${scopeConfigVersion}, ${scopeScoringVersion}))
        AND qd.band IN ('easy', 'medium', 'hard')
      GROUP BY 1, 2
    `,
    // §2.3: median of the per-answer active time the session clock stored, answered rows only.
    prisma.$queryRaw`
      SELECT count(*)::int AS "answeredCount",
             COALESCE((percentile_cont(0.5) WITHIN GROUP (ORDER BY a."elapsedActiveMs"))::float8, 0) AS "medianMs"
      FROM "answer_sheet" a
      JOIN "session" s ON s.id = a."sessionId"
      JOIN "score_result" r ON r."sessionId" = s.id
      WHERE a."selectedOption" IS NOT NULL
        AND s.status = 'submitted'
        AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
        AND (${scopeConfigId}::text IS NULL OR (s."examConfigId", s."configVersion", s."scoringVersion") = (${scopeConfigId}::text, ${scopeConfigVersion}, ${scopeScoringVersion}))
    `,
    prisma.sessionDeletion.findMany({ orderBy: { deletedAt: 'desc' }, select: { deletedAt: true } }),
    prisma.competency.findMany({ select: { id: true, parentId: true, test: true } }),
  ]);

  const testOf = new Map(competencies.map((c) => [c.id, c.test]));

  /** @typedef {{earned: number, possible: number, answeredCount: number, correctCount: number, sessionCount: number}} Sums */
  const bucketOf = (/** @type {Sums | undefined} */ row) => ({
    earned: Number(row?.earned ?? 0),
    possible: Number(row?.possible ?? 0),
    answeredCount: Number(row?.answeredCount ?? 0),
    correctCount: Number(row?.correctCount ?? 0),
    sessionCount: Number(row?.sessionCount ?? 0),
  });
  /** @param {ReturnType<typeof bucketOf>} bucket @param {'accuracy' | 'attainment'} metric */
  const cell = (bucket, metric) => ({
    ...metricOf(bucket, metric),
    sessionCount: bucket.sessionCount,
    ...(aggregate ? { sampleNote: SAMPLE_NOTE } : {}),
  });

  const perTest = {};
  for (const test of TESTS) {
    const metric = TEST_METRIC[test];
    perTest[test] = { metric, ...cell(bucketOf(perTestRows.find((row) => row.test === test)), metric) };
  }

  const perCompetency = {};
  for (const row of perCompetencyRows) {
    const metric = TEST_METRIC[testOf.get(row.id) ?? 'TWK'];
    perCompetency[row.id] = { metric, ...cell(bucketOf(row), metric) };
  }

  const difficulty = {};
  for (const test of TESTS) {
    difficulty[test] = {};
    for (const band of BANDS) {
      difficulty[test][band] = cell(bucketOf(difficultyRows.find((row) => row.test === test && row.band === band)), TEST_METRIC[test]);
    }
  }

  // §6 `testMean`: the user's own mean per test — the reportable perTest percent, `null` when the
  // cell has none.
  const testMean = Object.fromEntries(TESTS.map((test) => [test, perTest[test].percent]));

  const medianMs = Math.round(Number(response[0]?.medianMs ?? 0));
  return {
    // The first triple's frozen values: the snapshot names the rule set its own perTest cells were
    // scored under (§6.2: one snapshot per triple; `comparability.versions` lists every one).
    configId: versions[0]?.configId ?? '',
    configVersion: Number(versions[0]?.configVersion ?? 0),
    scoringVersion: Number(versions[0]?.scoringVersion ?? 0),
    perTest,
    perCompetency,
    difficulty,
    responseTime: { medianSeconds: Math.round(medianMs / 1000), answeredCount: Number(response[0]?.answeredCount ?? 0) },
    testMean,
    comparability: {
      mixed: versions.length > 1,
      versions: versions.map((row) => ({
        configId: row.configId,
        configVersion: Number(row.configVersion),
        scoringVersion: Number(row.scoringVersion),
        sessionCount: Number(row.sessionCount),
      })),
    },
    history: { deletedSessionCount: deletions.length, lastDeletionAt: deletions[0]?.deletedAt ?? null },
  };
}

/**
 * The per-competency `TrendSeries` (ANALYTICS_ENGINE §5, `TrendSeries` §6): one point per session
 * touching the competency, ordered oldest first; below three sessions it is `insufficient_data`
 * ("butuh ≥3 sesi"). The comparability gate is the version triple: the series plots one triple —
 * the latest-submitted session's — and never averages across triples (§5), because the learner
 * area offers no config filter.
 *
 * The per-session sums come from SQL (AUD-10), so a trend reads one row per session, not every
 * stored competency bucket.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} competencyId
 * @param {string | null} participantId one learner's trend, or `null` for the admin view
 * @returns {Promise<object>} TrendSeries
 */
export async function buildTrendSeries(prisma, competencyId, participantId = null) {
  // Leaf scope: the node's own bucket when it is a leaf, else the sum of its leaf buckets present
  // in each session (§2.2's roll-up, applied per session rather than over the whole set).
  const competencies = await prisma.competency.findMany({ select: { id: true, parentId: true } });
  const parentOf = new Map(competencies.map((c) => [c.id, c.parentId]));
  const hasChildren = new Set([...parentOf.values()].filter((p) => p !== null));
  /** @type {string[]} the leaf ids the competency's scope covers */
  const scope = hasChildren.has(competencyId)
    ? competencies.filter((c) => {
      let parent = c.parentId;
      while (typeof parent === 'string') {
        if (parent === competencyId) return true;
        parent = parentOf.get(parent);
      }
      return false;
    }).map((c) => c.id)
    : [competencyId];

  if (scope.length === 0) {
    return { competencyId, points: [], state: 'insufficient_data', direction: 'stable' };
  }

  // §5 comparability gate: pick the latest-submitted session's triple among the sessions touching
  // this competency, then plot only that triple. A trend below three sessions of the same triple
  // stays `insufficient_data`; no direction is ever computed across mixed rule sets.
  const rows = await prisma.$queryRaw`
    WITH candidates AS (
      SELECT s.id AS "sessionId", s."submittedAt" AS "finishedAt",
             s."examConfigId" AS "configId", s."configVersion", s."scoringVersion",
             sum((e.value->>'earned')::int)::int AS earned,
             sum((e.value->>'possible')::int)::int AS possible,
             sum((e.value->>'answeredCount')::int)::int AS "answeredCount"
      FROM "session" s
      JOIN "score_result" r ON r."sessionId" = s.id
      CROSS JOIN LATERAL jsonb_each(r."byCompetencyJson"::jsonb) e
      WHERE s.status = 'submitted'
        AND (${participantId}::text IS NULL OR s."participantId" = ${participantId}::text)
        AND e.key = ANY(${scope}::text[])
      GROUP BY s.id, s."submittedAt", s."examConfigId", s."configVersion", s."scoringVersion"
      HAVING sum((e.value->>'possible')::int) > 0
    ), chosen AS (
      SELECT "configId", "configVersion", "scoringVersion"
      FROM candidates
      ORDER BY "finishedAt" DESC, "sessionId" DESC
      LIMIT 1
    )
    SELECT c."sessionId", c."finishedAt", c.earned, c.possible, c."answeredCount"
    FROM candidates c
    JOIN chosen t
      ON (c."configId", c."configVersion", c."scoringVersion") =
         (t."configId", t."configVersion", t."scoringVersion")
    ORDER BY c."finishedAt" ASC, c."sessionId" ASC
  `;

  /** @type {{sessionId: string, finishedAt: string, percent: number | null, answeredCount: number}[]} */
  const points = [];
  const percents = [];
  for (const row of rows) {
    const earned = Number(row.earned);
    const possible = Number(row.possible);
    points.push({
      sessionId: String(row.sessionId),
      finishedAt: row.finishedAt ?? '',
      percent: roundPercent(earned / possible),
      answeredCount: Number(row.answeredCount),
    });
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
