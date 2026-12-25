/**
 * Exam-config aggregate: management list, detail, create and approval (API_ENDPOINTS §2, API_SPECIFICATION §7.2,
 * CPNS_2026_REGULATIONS §4.1–§4.4).
 *
 * Only `pathway: 'CPNS'` rows with `dataProvenance: 'seed'` are addressable: a retained `legacy` row is evidence only
 * and is never returned by a selectable route (AGENTS.md constraint 2). Approval appends one row and changes nothing
 * on the config itself (§4.3). Creating a config changes the usable-config set, so it takes the global resolution
 * lock before its first read and holds it through its write (AUD-99).
 */

import { randomUUID } from 'node:crypto';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { currentApproval } from '../domain/approval.js';
import { acknowledgementsFor, toConfigSummary, toExamConfig } from '../domain/exam-config.js';
import { nextConfigVersion, parseCreateConfig, RESOLVE_LOCK } from '../domain/exam-config-create.js';
import { LOCAL_USER } from './session.js';

/** Newest approval first; `id` breaks ties (two rows can share a timestamp within one millisecond). */
const APPROVAL_ORDER = Object.freeze([{ approvedByUserAt: 'desc' }, { id: 'desc' }]);

/**
 * A config is addressable through these routes only when it is a CPNS seed row.
 * @param {object} config `exam_config` row
 * @returns {boolean}
 */
function isAddressable(config) {
  return config.pathway === 'CPNS' && config.dataProvenance === 'seed';
}

/**
 * The acknowledgements the §7.2 request must carry — the fixed `UNV-` list of `domain/exam-config.js`
 * `acknowledgementsFor`, read off the config's state. Free text is never scanned.
 * @param {object} config `exam_config` row
 * @returns {Array<{id: string, text: string}>}
 */
export function outstandingWarnings(config) {
  return acknowledgementsFor(config);
}

/**
 * Check the client's acknowledgements against the set the config requires right now: every required id exactly
 * once, no unknown id, no duplicate (duplicates are already refused by the parser, this guards direct callers).
 * @param {unknown} acknowledged the request's `acknowledgedWarnings`
 * @param {Array<{id: string}>} required `outstandingWarnings(config)`
 * @returns {Array<{path: string, message: string, rule: string}>} empty when the sets are equal
 */
function acknowledgementFailures(acknowledged, required) {
  if (!Array.isArray(acknowledged) || !acknowledged.every((id) => typeof id === 'string')) {
    return [{ path: 'acknowledgedWarnings', message: 'acknowledgedWarnings must be an array of strings.', rule: 'acknowledgement_exact_set' }];
  }
  const wanted = required.map((warning) => warning.id);
  const given = new Set(acknowledged);
  const fields = [];
  const missing = wanted.filter((id) => !given.has(id));
  const extra = [...given].filter((id) => !wanted.includes(id));
  if (missing.length > 0) {
    fields.push({ path: 'acknowledgedWarnings', message: `Every outstanding warning must be acknowledged: ${missing.join(', ')}.`, rule: 'acknowledgement_exact_set' });
  }
  if (extra.length > 0) {
    fields.push({ path: 'acknowledgedWarnings', message: `Not an outstanding warning: ${extra.join(', ')}.`, rule: 'acknowledgement_exact_set' });
  }
  if (acknowledged.length !== given.size) {
    fields.push({ path: 'acknowledgedWarnings', message: 'An acknowledgement may be listed only once.', rule: 'acknowledgement_exact_set' });
  }
  return fields;
}

/**
 * Every approval for a config, newest first.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId
 * @returns {Promise<object[]>}
 */
async function approvalsFor(prisma, configId) {
  return prisma.provisionalApproval.findMany({ where: { configId }, orderBy: APPROVAL_ORDER });
}

/**
 * GET /exam-configs: CPNS configs with state, versions and approval status; `legacy` rows are excluded.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @returns {Promise<object[]>}
 */
export async function listExamConfigs(prisma) {
  const [configs, thresholdRows, approvals] = await Promise.all([
    prisma.examConfig.findMany({ where: { pathway: 'CPNS', dataProvenance: 'seed' }, orderBy: [{ configVersion: 'desc' }, { id: 'asc' }] }),
    prisma.thresholds.findMany(),
    prisma.provisionalApproval.findMany({ orderBy: APPROVAL_ORDER }),
  ]);
  const thresholdsById = new Map(thresholdRows.map((row) => [row.examConfigId, row]));
  const approvalsByConfig = new Map();
  for (const row of approvals) {
    const list = approvalsByConfig.get(row.configId) ?? [];
    list.push(row);
    approvalsByConfig.set(row.configId, list);
  }

  return configs.map((config) => {
    const approval = approvalsByConfig.has(config.id) ? currentApproval({ configId: config.id, configVersion: config.configVersion }, approvalsByConfig.get(config.id)) : null;
    return {
      ...toConfigSummary(config, thresholdsById.get(config.id) ?? null),
      examYear: config.examYear,
      dataProvenance: config.dataProvenance,
      approvedAt: approval?.approvedByUserAt ?? null,
    };
  });
}

/**
 * One config with its basis, thresholds and current approval, or `NOT_FOUND` (a `legacy` row is not addressable).
 *
 * The approval is the one binding *this* `(configId, configVersion)` pair (AUD-98). An approval recorded for an
 * earlier version of the same id never applies to a later version — that was the version-blind defect.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId
 * @returns {Promise<{config: object, basisRefs: object[], thresholds: object | null, approval: object | null}>}
 */
async function loadConfig(prisma, configId) {
  const config = await prisma.examConfig.findUnique({ where: { id: configId } });
  if (!config || !isAddressable(config)) throw notFound('exam_config', configId);
  // `basis_ref.id` is `<configId>:<number>` and would sort against the request order, so the order comes from
  // `accessedAt` (one creation instant per request) with the id only breaking ties between fixtures.
  const [basisRefs, thresholds, approvals] = await Promise.all([
    prisma.basisRef.findMany({ where: { examConfigId: configId }, orderBy: [{ accessedAt: 'asc' }, { id: 'asc' }] }),
    prisma.thresholds.findUnique({ where: { examConfigId: configId } }),
    approvalsFor(prisma, configId),
  ]);
  const approval = currentApproval({ configId: config.id, configVersion: config.configVersion }, approvals);
  return { config, basisRefs, thresholds, approval };
}

/**
 * POST /exam-configs (API_ENDPOINTS §2, FR-E5). One transaction under the resolution lock, then the id's own lock
 * (AUD-99 lock order: global → per id). The three inserts either all happen or none does, and no resolver can
 * observe a half-written config.
 *
 * `exam_config` is keyed by `id` alone (one row per config), so `configVersion` is the row's own version, taken one
 * above any version an approval already recorded for that id — a version that carries an approval is never reused.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {unknown} body the raw request body
 * @param {string} nowIso server clock, recorded as each basis ref's `accessedAt`
 * @returns {Promise<object>} the created config, as `GET /exam-configs/:id` returns it
 */
export async function createExamConfig(prisma, body, nowIso) {
  /** @type {string} */
  let createdId;
  try {
    await prisma.$transaction(async (tx) => {
      // `pg_advisory_xact_lock` returns `void`, which the Prisma adapter cannot deserialize; cast to text.
      await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', [RESOLVE_LOCK]);
      const requested = typeof body === 'object' && body !== null ? body.id : undefined;
      if (typeof requested === 'string') await lockConfigId(tx, requested);
      // Read under the locks: whether this id is taken, and the highest version an approval already claims for it.
      const taken = typeof requested === 'string' ? await tx.examConfig.findUnique({ where: { id: requested } }) : null;
      const approvalOfId = typeof requested === 'string'
        ? await tx.provisionalApproval.aggregate({ where: { configId: requested }, _max: { configVersion: true } })
        : null;
      const draft = parseCreateConfig(body, { takenIds: taken === null ? [] : [requested] });
      createdId = draft.config.id;
      const configVersion = nextConfigVersion(null, approvalOfId?._max.configVersion);
      await tx.examConfig.create({ data: { ...draft.config, configVersion } });
      await tx.basisRef.createMany({
        data: draft.basisRefs.map((ref) => ({
          // `<configId>:<number>` keeps two instruments sharing a number addressable, and the order stable.
          id: `${createdId}:${ref.number}`,
          examConfigId: createdId,
          tier: ref.tier,
          pathway: 'CPNS',
          title: ref.document,
          source: ref.scope,
          url: ref.sourceUrl,
          accessedAt: nowIso,
        })),
      });
      if (draft.thresholds !== null) {
        await tx.thresholds.create({ data: { examConfigId: createdId, ...toThresholdRow(draft.thresholds, draft.basisRefs) } });
      }
    }, { isolationLevel: 'ReadCommitted' });
  } catch (error) {
    if (error instanceof AppError) throw error;
    // The id check above runs under the per-id lock, so a unique violation here is a basis ref id already used.
    if (/** @type {any} */ (error)?.code === 'P2002') {
      throw validationError([{ path: 'basisRefs', message: 'Two basis refs share a number; each is stored once per config.', rule: 'unique_items' }]);
    }
    throw error;
  }
  return getExamConfig(prisma, /** @type {string} */ (createdId));
}

/**
 * Take the per-id lock, after the global one (AUD-99 lock order: global → per id).
 * @param {{$queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>}} tx
 * @param {string} configId
 * @returns {Promise<void>}
 */
async function lockConfigId(tx, configId) {
  await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', [`exam_config:${configId}`]);
}

/**
 * The `thresholds` columns for a threshold set: the mode's values, everything else explicitly `null` (the table's
 * `thresholds_values_check` requires exactly that), and the evidence the threshold cites — the first basis ref the
 * create request carried, the tier and pathway PF-09/PF-10 read.
 * @param {{mode: string} & Record<string, number>} thresholds
 * @param {Array<{number: string, tier: string}>} basisRefs
 * @returns {{mode: string, twk: number | null, tiu: number | null, tkp: number | null, total: number | null, sourceJson: string}}
 */
function toThresholdRow(thresholds, basisRefs) {
  return {
    mode: thresholds.mode,
    twk: thresholds.TWK ?? null,
    tiu: thresholds.TIU ?? null,
    tkp: thresholds.TKP ?? null,
    total: thresholds.total ?? null,
    sourceJson: JSON.stringify({ number: basisRefs[0]?.number ?? null, tier: basisRefs[0]?.tier ?? null, pathway: 'CPNS' }),
  };
}
/**
 * GET /exam-configs/:id (API_ENDPOINTS §2).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId
 * @returns {Promise<object>}
 */
export async function getExamConfig(prisma, configId) {
  return toExamConfig(await loadConfig(prisma, configId));
}

/**
 * POST /exam-configs/:id/approval (API_SPECIFICATION §7.2). The four bound values are read server-side from the
 * config at this instant; the client supplies only `configId` and the acknowledgements.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId path `:id`
 * @param {{configId?: unknown, acknowledgedWarnings?: unknown}} body already shape-checked by the route
 * @param {string} nowIso server clock
 * @returns {Promise<{approval: object, config: object}>}
 */
export async function approveConfig(prisma, configId, body, nowIso) {
  // The table is append-only, so a duplicate is permanent: one transaction-scoped lock per config makes the
  // idempotency check and the insert one decision (AUD-129).
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`exam_config:approve:${configId}`}))::text`;
    const loaded = await loadConfig(tx, configId);
    const { config } = loaded;

    const fields = [];
    if (body.configId !== configId) fields.push({ path: 'configId', message: 'configId must equal the path id.', rule: 'matches_path' });
    const acknowledged = /** @type {string[]} */ (body.acknowledgedWarnings);
    // Recomputed here from the config read in this call, never taken from the client or from an earlier response.
    fields.push(...acknowledgementFailures(acknowledged, outstandingWarnings(config)));
    if (fields.length > 0) throw new AppError('VALIDATION_FAILED', 'One or more fields are invalid.', { fields });

    if (config.state !== 'provisional') {
      throw conflict('exam_config', 'state_not_provisional', `Only a provisional config can be approved; this one is ${config.state}.`);
    }

    // Idempotency: an existing approval for the current four values is returned unchanged.
    const existing = currentApproval({ configId: config.id, configVersion: config.configVersion }, await approvalsFor(tx, config.id));
    if (existing) {
      return { approval: existing, config: toConfigSummary(config, loaded.thresholds) };
    }

    const id = `apr_${randomUUID()}`;
    const approval = {
      id,
      configId: config.id,
      configVersion: config.configVersion,
      scoringVersion: config.scoringVersion,
      regulatoryBasisHash: config.regulatoryBasisHash,
      approvedByUserAt: nowIso,
      approvedBy: LOCAL_USER,
      acknowledgedWarningsJson: JSON.stringify(acknowledged),
    };
    // The table's columns only; `acknowledgedWarnings` is recomposed on read (`domain/approval.js`).
    await tx.provisionalApproval.create({ data: approval });
    const { id: _id, acknowledgedWarningsJson: _json, ...wire } = approval;
    return { approval: { ...wire, acknowledgedWarnings: acknowledged }, config: toConfigSummary(config, loaded.thresholds) };
  });
}

/** The reasons a config cannot be deleted (AUD-99), most decisive first. */
export const DELETION_BLOCKERS = Object.freeze([
  'in_use_by_session',
  'has_approval_history',
  'has_package_pins',
  'is_active_default',
]);

/**
 * Why this config cannot be deleted, with the counts the reader needs to understand each reason.
 *
 * Read-only and advisory: the `DELETE` route repeats every check inside its own transaction and never trusts this
 * answer, so a blocker can appear between the two calls and the delete is still refused.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} config `exam_config` row
 * @param {{activeConfigId: string | null}} input the config the resolver currently binds
 * @returns {Promise<{blockers: Array<{reason: string, count?: number, message: string}>, impact: {basisRefsRemoved: number, thresholdsRemoved: number}}>}
 */
async function deletionState(prisma, config, { activeConfigId }) {
  const [sessions, approvals, pins, basisRefs, thresholds] = await Promise.all([
    prisma.session.count({ where: { examConfigId: config.id } }),
    prisma.provisionalApproval.count({ where: { configId: config.id } }),
    prisma.packageVersion.count({ where: { examConfigId: config.id } }),
    prisma.basisRef.count({ where: { examConfigId: config.id } }),
    prisma.thresholds.count({ where: { examConfigId: config.id } }),
  ]);
  const blockers = [];
  // The pick-promotion blocker leads: it is the same test the DELETE applies, so a refused delete always names it.
  if (activeConfigId === config.id) {
    blockers.push({ reason: 'is_active_default', message: 'Konfigurasi ini sedang menjadi acuan aktif tryout; hapus hanya setelah konfigurasi lain menggantikannya.' });
  }
  if (sessions > 0) {
    blockers.push({ reason: 'in_use_by_session', count: sessions, message: `${sessions} sesi mereferensikan konfigurasi ini; riwayat sesi tidak boleh hilang.` });
  }
  if (approvals > 0) {
    blockers.push({ reason: 'has_approval_history', count: approvals, message: `${approvals} persetujuan tercatat untuk konfigurasi ini; riwayat persetujuan bersifat tetap.` });
  }
  if (pins > 0) {
    blockers.push({ reason: 'has_package_pins', count: pins, message: `${pins} versi paket menyematkan konfigurasi ini; paket akan kehilangan acuan aturannya.` });
  }
  return { blockers, impact: { basisRefsRemoved: basisRefs, thresholdsRemoved: thresholds } };
}

/**
 * GET /exam-configs/:id/deletion-impact (API_ENDPOINTS §2, AUD-99).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId
 * @returns {Promise<{configId: string, deletable: boolean, blockers: object[], impact: object}>}
 */
export async function configDeletionImpact(prisma, configId) {
  const config = await prisma.examConfig.findUnique({ where: { id: configId } });
  if (!config || !isAddressable(config)) throw notFound('exam_config', configId);
  const active = await activeConfigId(prisma);
  // Only the promotion question can block for the default (the DELETE refuses on the same test, not on rank).
  const { blockers, impact } = await deletionState(prisma, config, { activeConfigId: null });
  // `deletable` is advisory, so it also answers the post-mutation question: would removing this row promote another
  // config to the resolver's pick? That is what the DELETE's final invariant refuses.
  const promotesReplacement = active !== configId && (await activeConfigId(prisma, [configId])) !== active;
  if (promotesReplacement) {
    blockers.push({ reason: 'is_active_default', message: 'Menghapus konfigurasi ini akan mengganti acuan aktif tryout ke konfigurasi lain; tetapkan penggantinya lebih dulu.' });
  }
  return { configId, deletable: blockers.length === 0, blockers, impact };
}

/**
 * The config the resolver binds now — the same predicate and order as `repositories/session.js` `resolveConfig`
 * (CPNS, seed, verified or provisional; `official_verified` first, then newest version). The order is expressed in
 * SQL because `state` sorts by name, not by the precedence the resolver applies.
 * @param {import('../generated/prisma/client.ts').PrismaClient | object} client a Prisma client or transaction client
 * @param {string[]} [excluding] ids to answer for as if they were already gone (the deletion-impact preview)
 * @returns {Promise<string | null>}
 */
async function activeConfigId(client, excluding = []) {
  const [row] = await client.$queryRawUnsafe(
    `SELECT "id" FROM "exam_config"
      WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
        AND NOT ("id" = ANY($1::text[]))
      ORDER BY ("state" = 'official_verified') DESC, "configVersion" DESC, "id" ASC
      LIMIT 1`,
    [excluding],
  );
  return row?.id ?? null;
}

/**
 * DELETE /exam-configs/:id (API_ENDPOINTS §2, AUD-99). A hard delete, allowed only for a config nothing depends on:
 * no session, no approval history, no package pin, and not a config whose removal would change what a new session
 * binds. `basis_ref` and `thresholds` go with it (their foreign keys cascade); approvals, sessions and pins are never
 * touched.
 *
 * One transaction, `READ COMMITTED`, lock order global → usable set (`FOR SHARE`) → per id (the same order every writer
 * uses). Every blocker is
 * re-checked here; the `deletion-impact` answer is never trusted. The usable set and the resolver's pick are then
 * evaluated as they would be after the delete: a delete that would leave none is answered `409 last_usable_config`,
 * and one that would hand the pick to another row `409 is_active_default`. Being the current pick is not a blocker by
 * itself — a delete that leaves the pick unchanged commits (it is what lets a stale newer row be removed).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} configId
 * @returns {Promise<void>} resolves on delete; throws `NOT_FOUND` or `CONFLICT` with `details.reason`
 */
export async function deleteExamConfig(prisma, configId) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))::text', [RESOLVE_LOCK]);
    await lockConfigId(tx, configId);
    // The decision reads the whole usable set (the resolver's pick, the remaining count), so it takes a share lock on
    // that set first: a concurrent version bump or approval cannot change the pick between the check and the delete.
    await tx.$queryRawUnsafe(`SELECT id FROM "exam_config" WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional') ORDER BY id FOR SHARE`);
    // `FOR UPDATE` on the target after the share lock: the row cannot change under the checks below.
    const [locked] = await tx.$queryRawUnsafe('SELECT id FROM "exam_config" WHERE id = $1 FOR UPDATE', configId);
    if (locked === undefined) throw notFound('exam_config', configId);
    const config = await tx.examConfig.findUnique({ where: { id: configId } });
    if (!config || !isAddressable(config)) throw notFound('exam_config', configId);

    // The config a new session binds before this delete. It is refused only when removing it would change that choice
    // — the same post-mutation invariant checked below. The newest usable row is usually not "active" (BR-E5 ranks
    // `official_verified`, then `configVersion`), so refusing on rank alone would make every legacy fixture
    // undeletable and leave no route to the row beneath it. Re-portrayed before the pre-checks, so their `CONFLICT`
    // reasons are the one the caller would hit first.
    const previousActive = await activeConfigId(tx);
    const isActiveDefault = (await activeConfigId(tx, [configId])) !== previousActive;
    const { blockers } = await deletionState(tx, config, { activeConfigId: isActiveDefault ? configId : null });
    if (blockers.length > 0) {
      throw new AppError('CONFLICT', 'The configuration is in use and cannot be deleted.', {
        resource: 'exam_config',
        reason: blockers[0].reason,
        blockers,
      });
    }
    // What matters is the state a resolver sees once this commits, so both invariants are evaluated with this id
    // treated as gone — before the mutation, which a `READ COMMITTED` delete never observes. That also answers them
    // for a row newer than the current pick, which the delete cannot remove from the snapshot.
    const [remaining] = await tx.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM "exam_config"
        WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
          AND NOT ("id" = $1)`,
      configId,
    );
    if (remaining.n === 0) {
      throw new AppError('CONFLICT', 'Deleting this configuration would leave no usable one.', {
        resource: 'exam_config',
        reason: 'last_usable_config',
      });
    }
    if (isActiveDefault) {
      throw new AppError('CONFLICT', 'Deleting this configuration would change the config new tryouts use.', {
        resource: 'exam_config',
        reason: 'is_active_default',
      });
    }
    await tx.examConfig.delete({ where: { id: configId } });
  }, { isolationLevel: 'ReadCommitted' });
}
