/**
 * Package aggregate: listing, current version, availability (API_ENDPOINTS §3, PACKAGE_SPECIFICATION §2–§4, §5).
 *
 * The only write is retiring; selection itself lives in `session.js` because it needs the same eligibility query.
 */

import { AppError, conflict, notFound } from '../errors.js';
import { parseJson } from '../domain/exam-config.js';
import { planRoster, resolveConfig } from './session.js';

/** The `kind` the drill route writes: a package made for one participant's weak competencies (SEC-08). */
const PERSONAL_KIND = 'submateri';

/**
 * Whether a package's definition is a personal weakness drill. Such a package names the participant's weak
 * competencies, so it is visible only to that participant; the owner surface still lists every package.
 * @param {string} definitionJson
 * @returns {boolean}
 */
export function isPersonalPackage(definitionJson) {
  try {
    return JSON.parse(definitionJson)?.kind === PERSONAL_KIND;
  } catch {
    return false;
  }
}

/**
 * Whether one listed package may be shown to `viewer`. `undefined` is the owner surface (no participant identity),
 * which sees every package; a personal drill whose owner is another participant is hidden.
 * @param {{definitionJson: string, ownerParticipantId?: string | null}} row
 * @param {string | undefined} viewer
 * @returns {boolean}
 */
export function isPackageVisibleTo(row, viewer) {
  if (viewer === undefined || !isPersonalPackage(row.definitionJson)) return true;
  return row.ownerParticipantId === viewer;
}

/**
 * Active rows of `package` joined with their highest `package_version` (the current version); a retired package is
 * no longer listed, though its versions and sessions stay readable (§5).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {'tryout' | 'latihan' | null} mode
 * @returns {Promise<object[]>}
 */
export async function listPackages(prisma, mode) {
  if (mode) {
    return prisma.$queryRaw`
      SELECT p."id", p."mode", p."source", p."retiredAt",
             v."version" AS "currentVersion", v."definitionJson", v."titleId",
             v."examConfigId", v."examConfigVersion",
             (SELECT s."participantId" FROM "session" s
              WHERE s."packageId" = p."id" AND s."participantId" IS NOT NULL
              ORDER BY s."startedAt" LIMIT 1) AS "ownerParticipantId"
      FROM "package" p
      JOIN LATERAL (
        SELECT "version", "definitionJson", "titleId", "examConfigId", "examConfigVersion" FROM "package_version"
        WHERE "packageId" = p."id" ORDER BY "version" DESC LIMIT 1
      ) v ON true
      WHERE p."mode" = ${mode} AND p."retiredAt" IS NULL
      ORDER BY p."mode", v."titleId"`;
  }
  return prisma.$queryRaw`
    SELECT p."id", p."mode", p."source", p."retiredAt",
           v."version" AS "currentVersion", v."definitionJson", v."titleId",
           v."examConfigId", v."examConfigVersion",
           (SELECT s."participantId" FROM "session" s
            WHERE s."packageId" = p."id" AND s."participantId" IS NOT NULL
            ORDER BY s."startedAt" LIMIT 1) AS "ownerParticipantId"
    FROM "package" p
    JOIN LATERAL (
      SELECT "version", "definitionJson", "titleId", "examConfigId", "examConfigVersion" FROM "package_version"
      WHERE "packageId" = p."id" ORDER BY "version" DESC LIMIT 1
    ) v ON true
    WHERE p."retiredAt" IS NULL
    ORDER BY p."mode", v."titleId"`;
}

/**
 * One package with the version a new session would use: the requested version when it exists, else the current
 * one.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} packageId
 * @param {number | null} [version]
 * @returns {Promise<{pkg: object, version: object} | null>}
 */
export async function findPackage(prisma, packageId, version = null) {
  const pkg = await prisma.package.findUnique({ where: { id: packageId } });
  if (!pkg) return null;
  let row;
  if (version !== null) {
    row = await prisma.packageVersion.findUnique({ where: { packageId_version: { packageId, version } } });
  } else {
    row = await prisma.packageVersion.findFirst({ where: { packageId }, orderBy: { version: 'desc' } });
  }
  if (!row) return null;
  return { pkg, version: row };
}

/**
 * The package view shared by the list and the detail route (FRONTEND_DATA_CONTRACTS `Package`). Selection is a live
 * preview (§4.4); the start re-runs it and freezes the result.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {{pkg: object, version: object}} found
 * @returns {Promise<object>}
 */
export async function toPackageView(prisma, { pkg, version }) {
  const definition = parseJson(version.definitionJson);
  // Preview what a new session would select: same config resolution, so a full simulation is judged per test. An
  // unusable config leaves the selection null, which `availabilityOf` reports as unavailable.
  const plan = definition ? await previewPlan(prisma, version, definition) : null;
  const selection = plan && { eligibleTotal: plan.eligible, selected: plan.selected.length, required: plan.required, repeatCount: plan.repeatCount, shortfall: plan.shortfall };
  const availability = availabilityOf({ pkg, definition, selection });

  return {
    id: pkg.id,
    mode: pkg.mode,
    source: pkg.source,
    titleId: version.titleId,
    version: version.version,
    definition,
    examConfigId: version.examConfigId ?? null,
    examConfigVersion: version.examConfigVersion ?? null,
    availability,
    retiredAt: pkg.retiredAt,
  };
}

/**
 * Run the same roster plan a new session would, so the preview reports the stock the start would actually get.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} version the `package_version` row
 * @param {object} definition
 * @returns {Promise<object | null>} the plan, or null when no usable config exists
 */
async function previewPlan(prisma, version, definition) {
  try {
    const { config } = await resolveConfig(prisma, version);
    return await planRoster(prisma, definition, config);
  } catch (error) {
    if (error instanceof AppError) return null;
    throw error;
  }
}

/**
 * Stock, need, repeat count and startability (§4.3). A package is startable when the roster can be filled with at
 * least one question; a test short of its count in a full simulation is a hard stop, as the start would be.
 * @param {{pkg: object, definition: object | null, selection: {eligibleTotal: number, selected: number, required: number, repeatCount: number, shortfall?: {test: string, required: number, eligible: number}[]} | null}} input
 * @returns {object}
 */
export function availabilityOf({ definition, selection }) {
  const required = selection?.required ?? definition?.itemCount ?? 0;
  const eligible = selection?.eligibleTotal ?? 0;
  const shortfall = selection?.shortfall ?? null;
  const short = shortfall?.[0];
  const unavailableReason = !definition
    ? 'Definisi paket tidak dapat dibaca.'
    : required <= 0
      ? 'Paket tidak menetapkan jumlah soal.'
      : eligible === 0
        ? 'Belum ada soal layak untuk paket ini. Tambahkan soal di Bank Soal.'
        : short
          ? `Stok soal ${short.test} kurang: tersedia ${short.eligible}, dibutuhkan ${short.required}.`
          : (selection?.selected ?? 0) < required
            ? `Stok soal layak kurang ${required - (selection?.selected ?? 0)} soal.`
            : null;

  return {
    eligibleStock: eligible,
    requiredStock: required,
    repeatCount: selection?.repeatCount ?? 0,
    startable: definition !== null && required > 0 && (selection?.selected ?? 0) > 0 && !short,
    unavailableReason,
    shortfall,
  };
}

/**
 * Retire a package (PACKAGE_SPECIFICATION §5 "deleting a package retires it"): the row keeps `retiredAt`, and its
 * versions and sessions stay untouched because a session may reference them. Retiring twice is refused.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} packageId
 * @param {string} retiredAt ISO timestamp of the act
 * @returns {Promise<{pkg: object, version: object}>} the retired package with its current version
 */
export async function retirePackage(prisma, packageId, retiredAt) {
  // BUG-002: one conditional UPDATE decides the retire, so a concurrent retire or session start sees a single row
  // lock instead of a check-then-write gap.
  const { count } = await prisma.package.updateMany({ where: { id: packageId, retiredAt: null }, data: { retiredAt } });
  if (count === 0) {
    const existing = await prisma.package.findUnique({ where: { id: packageId } });
    if (!existing) throw notFound('package', packageId);
    throw conflict('package', 'illegal_transition', 'The package is already retired.');
  }
  const found = await findPackage(prisma, packageId);
  if (!found) throw notFound('package', packageId);
  return found;
}

/**
 * Throw `NOT_FOUND` when the package is another participant's personal drill. A caller without a participant identity
 * is the owner surface and may reach every package (SEC-08).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {{pkg: object, version: object}} found
 * @param {string | undefined} viewer
 * @returns {Promise<void>}
 */
export async function requirePackageAccess(prisma, found, viewer) {
  if (viewer === undefined || !isPersonalPackage(found.version.definitionJson)) return;
  const first = await prisma.session.findFirst({
    where: { packageId: found.pkg.id, participantId: { not: null } },
    orderBy: { startedAt: 'asc' },
    select: { participantId: true },
  });
  if (first?.participantId !== viewer) throw notFound('package', found.pkg.id);
}
