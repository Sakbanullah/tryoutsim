/**
 * `/analytics` and `/recommendations` (API_ENDPOINTS §6, §11; API_SPECIFICATION §6; ANALYTICS_ENGINE
 * §5–§6; RECOMMENDATION_ENGINE §4–§5).
 *
 * Every metric is read from the stored `score_result` rows through the analytics repository —
 * nothing here re-scores or re-derives. The drill creates a `submateri` latihan package
 * (`repeatPolicy: 'allow_repeat'`, RECOMMENDATION_ENGINE §5) and starts its session through the
 * same `createSession` path POST /packages/:id/sessions uses.
 */

import { randomUUID } from 'node:crypto';
import { nowIso } from '../db/ids.js';
import { conflict, validationError } from '../errors.js';
import { parseBody } from '../domain/validate.js';
import { buildAnalyticsSnapshot, buildTrendSeries } from '../repositories/analytics.js';
import { createAnalyticsCache } from '../repositories/analytics-cache.js';
import { createSession } from '../repositories/session.js';
import { isTaxonomyIdFormat, findNode } from '../repositories/competency.js';

/**
 * The `MaterialOffer` for one competency (RECOMMENDATION_ENGINE §4): the newest approved material
 * scoped to the node or one of its ancestor domains is `available`; an unapproved one is
 * `draft_available` ("setujui_dulu" — a draft is not recommended until the user approves it);
 * nothing in scope is `none` with the generate action.
 * @param {import('pg').Pool} pool
 * @param {string} competencyId
 * @returns {Promise<{status: 'available', materialId: string, version: number, title: string} |
 *   {status: 'draft_available', materialId: string, hint: 'setujui_dulu'} |
 *   {status: 'none', action: 'generate_material'}>}
 */
export async function materialOffer(pool, competencyId) {
  // Scope: the node itself plus each ancestor, most specific first (§4 "bound to that competency
  // or to one of its ancestor domains").
  const { rows } = await pool.query(
    `WITH RECURSIVE chain AS (
       SELECT id, "parentId" FROM "competency" WHERE id = $1
       UNION ALL
       SELECT c.id, c."parentId" FROM "competency" c JOIN chain ON c.id = chain."parentId"
     )
     SELECT m.id, m.title, m.version FROM "material" m
     WHERE m.status = 'approved'
       AND m."approvalVersion" = m.version
       AND m."scopeJson"::jsonb ->> 'kind' IN ('competency', 'domain')
       AND m."scopeJson"::jsonb ->> 'competencyId' IN (SELECT id FROM chain)
     ORDER BY m."approvedAt" DESC NULLS LAST, m.id DESC
     LIMIT 1`,
    [competencyId],
  );
  if (rows[0]) {
    return { status: 'available', materialId: rows[0].id, version: rows[0].version, title: rows[0].title };
  }
  const { rows: draft } = await pool.query(
    `WITH RECURSIVE chain AS (
       SELECT id, "parentId" FROM "competency" WHERE id = $1
       UNION ALL
       SELECT c.id, c."parentId" FROM "competency" c JOIN chain ON c.id = chain."parentId"
     )
     SELECT m.id FROM "material" m
     WHERE m.status = 'draft'
       AND m."scopeJson"::jsonb ->> 'kind' IN ('competency', 'domain')
       AND m."scopeJson"::jsonb ->> 'competencyId' IN (SELECT id FROM chain)
     ORDER BY m.id DESC
     LIMIT 1`,
    [competencyId],
  );
  if (draft[0]) return { status: 'draft_available', materialId: draft[0].id, hint: 'setujui_dulu' };
  return { status: 'none', action: 'generate_material' };
}

/**
 * Every named id must exist, be a taxonomy id, and be non-deprecated (the drill's
 * `competencyIds` "are the lapsed leaves", RECOMMENDATION_ENGINE §5 — the frontend sends one leaf
 * per drill, and a deprecated node has no eligible stock by definition).
 * @param {import('pg').Pool} pool
 * @param {string[]} competencyIds
 * @returns {Promise<{path: string, message: string, rule: string}[]>}
 */
async function checkDrillCompetencies(pool, competencyIds) {
  /** @type {{path: string, message: string, rule: string}[]} */
  const fields = [];
  for (const [index, id] of competencyIds.entries()) {
    if (!isTaxonomyIdFormat(id)) {
      fields.push({ path: `competencyIds[${index}]`, message: 'Competency id is not a taxonomy id.', rule: 'format' });
      continue;
    }
    const node = await findNode(pool, id);
    if (node === null) fields.push({ path: `competencyIds[${index}]`, message: 'Competency does not exist.', rule: 'exists' });
    else if (node.deprecated) fields.push({ path: `competencyIds[${index}]`, message: 'Competency is deprecated.', rule: 'exists' });
  }
  return fields;
}

/** Target drill roster length (RECOMMENDATION_ENGINE §5: "a small stock still produces a drill"). */
const DRILL_ITEM_COUNT = 10;

/**
 * Register the analytics and recommendation routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{prisma: any, pool: import('pg').Pool, nowIso: () => string}} deps
 */
export function registerAnalyticsRoutes(router, { prisma, pool, nowIso: clock, analyticsCache = createAnalyticsCache() }) {
  /** The identity an analytics entry belongs to; `owner` is the unscoped admin view. */
  const who = (req) => /** @type {any} */ (req)?.participantId ?? 'owner';

  /** The whole-set snapshot (200; 200 with empty cells when nothing has been scored yet), cached briefly. */
  router.add('GET', '/analytics', async ({ req }) => ({
    data: await analyticsCache.get(`${who(req)}:analytics`, () =>
      buildAnalyticsSnapshot(prisma, /** @type {any} */ (req)?.participantId ?? null)),
  }));

  /** One competency's trend series (200, 400). */
  router.add('GET', '/analytics/trends', async ({ query, req }) => {
    const competencyId = query.get('competencyId');
    if (competencyId === null || !isTaxonomyIdFormat(competencyId)) {
      throw validationError([{ path: 'competencyId', message: 'competencyId is required.', rule: 'format' }]);
    }
    return {
      data: await analyticsCache.get(`${who(req)}:trend:${competencyId}`, () =>
        buildTrendSeries(prisma, competencyId, /** @type {any} */ (req)?.participantId ?? null)),
    };
  });

  /** The material offer for one competency (200, 400). */
  router.add('GET', '/recommendations/materials', async ({ query }) => {
    const competencyId = query.get('competencyId');
    if (competencyId === null || !isTaxonomyIdFormat(competencyId)) {
      throw validationError([{ path: 'competencyId', message: 'competencyId is required.', rule: 'format' }]);
    }
    return { data: await materialOffer(pool, competencyId) };
  });

  /**
   * Create a weakness drill package + session (201, 400, 409). Kind `submateri`,
   * `repeatPolicy: 'allow_repeat'` so a small stock still produces a drill; the roster length is
   * 10 or all available, whichever is smaller (§5 "with the repeat count stated before starting"
   * — the count travels in the package definition and the session runner's repeat fields).
   */
  router.add('POST', '/recommendations/drill', async ({ body, req }) => {
    const input = parseBody(body, [{ name: 'competencyIds', required: true, kind: 'stringArray', minItems: 1, itemMax: 50 }]);
    const competencyIds = /** @type {string[]} */ (input.competencyIds);
    const fields = await checkDrillCompetencies(pool, competencyIds);
    if (fields.length > 0) throw validationError(fields);

    // The drill's test is its competencies' (PF-07: one leaf, one test; the route refuses a mix).
    const nodes = await pool.query(
      `SELECT test FROM "competency" WHERE id = ANY($1::text[]) GROUP BY test`,
      [competencyIds],
    );
    if (nodes.rows.length !== 1) {
      throw conflict('package', 'test_mix', 'A drill draws from one test only; the competencies span several.');
    }
    const test = nodes.rows[0].test;
    const packageId = `pkg-drill-${randomUUID()}`;
    const pkg = await prisma.package.create({ data: { id: packageId, mode: 'latihan', source: 'custom', retiredAt: null } });
    const version = await prisma.packageVersion.create({
      data: {
        packageId,
        version: 1,
        titleId: 'Latihan — Drill',
        createdAt: clock(),
        definitionJson: JSON.stringify({ kind: 'submateri', test, itemCount: DRILL_ITEM_COUNT, competencyIds, repeatPolicy: 'allow_repeat' }),
      },
    });
    const { session } = await createSession(prisma, { pkg, version }, 'latihan', clock(), /** @type {any} */ (req)?.participantId ?? null);
    return { status: 201, data: { sessionId: session.id, packageId } };
  });
}
