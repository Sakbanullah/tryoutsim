/**
 * `/packages` (API_ENDPOINTS §3) and session creation (API_SPECIFICATION §7.4).
 *
 * Authoring belongs to another domain. Two writes live here: starting a session (the only way to start one,
 * API_ENDPOINTS §4) and retiring a package — "deleting a package retires it" (PACKAGE_SPECIFICATION §5), which is
 * the DELETE of the package API_ENDPOINTS §3 table documents.
 */

import { notFound, validationError } from '../errors.js';
import { parseBody } from '../domain/validate.js';
import { findPackage, isPackageVisibleTo, listPackages, requirePackageAccess, retirePackage, toPackageView } from '../repositories/package.js';
import { createSession, loadRunner } from '../repositories/session.js';
import { createPurgeService } from '../repositories/purge.js';

/**
 * Register the package routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{prisma: object, pool: import('pg').Pool, now: () => number, nowIso: () => string,
 *   isJobRunning?: (jobId: string | null) => boolean}} deps
 */
export function registerPackageRoutes(router, { prisma, pool, now, nowIso, isJobRunning = () => false }) {
  /** Packages with availability, filtered by `mode` (200, 400). */
  router.add('GET', '/packages', async ({ query, req }) => {
    const mode = query.get('mode');
    if (mode !== null && mode !== 'tryout' && mode !== 'latihan') {
      throw validationError([{ path: 'mode', message: 'mode must be tryout or latihan.', rule: 'enum' }]);
    }
    // A personal drill names its creator's weak competencies, so another participant never sees it (SEC-08).
    const viewer = /** @type {any} */ (req)?.participantId;
    const rows = (await listPackages(prisma, mode)).filter((row) => isPackageVisibleTo(row, viewer));
    return { data: await Promise.all(rows.map((row) => toPackageView(prisma, { pkg: row, version: row }))) };
  });

  /** One package at its current version, with startability (200, 404). */
  router.add('GET', '/packages/:id', async ({ params, req }) => {
    const found = await findPackage(prisma, params.id);
    if (!found) throw notFound('package', params.id);
    await requirePackageAccess(prisma, found, /** @type {any} */ (req)?.participantId);
    return { data: await toPackageView(prisma, found) };
  });

  /**
   * Retire a package: it leaves the list, while its versions, sessions, answers and results stay readable
   * (200, 404, 409 already retired).
   */
  router.add('POST', '/packages/:id/retire', async ({ params }) => {
    const retired = await retirePackage(prisma, params.id, nowIso());
    return { data: await toPackageView(prisma, retired) };
  });

  /** Start a session: roster, config binding and snapshot in one transaction (201, 400, 404, 409). */
  router.add('POST', '/packages/:id/sessions', async ({ params, body, req }) => {
    const input = parseBody(body, [
      { name: 'mode', required: true, kind: 'enum', values: ['tryout', 'latihan'] },
      { name: 'packageVersion', kind: 'int', min: 1 },
    ]);
    const version = /** @type {number | null} */ (input.packageVersion ?? null);
    if (!(await prisma.package.findUnique({ where: { id: params.id }, select: { id: true } }))) {
      throw notFound('package', params.id);
    }
    const found = await findPackage(prisma, params.id, version);
    if (!found) throw notFound('package_version', `${params.id}@${version ?? 'current'}`);
    await requirePackageAccess(prisma, found, /** @type {any} */ (req)?.participantId);

    const { session, configResolution } = await createSession(
      prisma,
      found,
      /** @type {'tryout' | 'latihan'} */ (input.mode),
      nowIso(),
      /** @type {any} */ (req)?.participantId ?? null,
    );
    return {
      status: 201,
      data: {
        session: {
          sessionId: session.id,
          configId: session.examConfigId,
          mode: session.mode,
          packageId: session.packageId,
          packageVersion: session.packageVersion,
          status: session.status,
          startedAt: session.startedAt,
        },
        runner: await loadRunner(prisma, session.id, now()),
        configResolution,
      },
    };
  });

  /**
   * Bulk delete of the selected packages (API_ENDPOINTS §3, PURGE_SPEC §3). A package is removed for good — retire
   * only hides it and keeps its sessions in Riwayat — so its sessions go first (through the sanctioned delete
   * function), then its append-only versions, then the package row. One transaction: all or none.
   */
  router.add('POST', '/packages/bulk-delete', async ({ body }) => {
    const input = parseBody(body, [{ name: 'packageIds', required: true, kind: 'stringArray', minItems: 1, itemMax: 200 }]);
    const packageIds = /** @type {string[]} */ (input.packageIds);
    const missing = [];
    for (const id of packageIds) {
      if (!(await prisma.package.findUnique({ where: { id }, select: { id: true } }))) missing.push({ path: 'packageIds', message: `Package ${id} does not exist.`, rule: 'exists' });
    }
    if (missing.length > 0) throw validationError(missing);
    const purge = createPurgeService({ pool, isJobRunning });
    const outcome = await purge.purge({ scope: 'package', targetIds: packageIds, allowTriggerBypass: true });
    const count = (key) => outcome.categories.find((c) => c.key === key)?.count ?? 0;
    return { data: { deletedCount: count('packages'), sessionsDeleted: count('sessions') } };
  });
}
