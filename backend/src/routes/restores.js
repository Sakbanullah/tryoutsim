/**
 * `POST /restores/validate` and `POST /restores` (DEPLOYMENT_AND_BACKUP §3, API_ENDPOINTS §10). Validation
 * never writes. A restore requires the archive path and the explicit `confirm: true` that stands for the
 * wizard's destructive confirmation step.
 */

import { AppError } from '../errors.js';

/**
 * Register the restore routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{restore: {validate: (archivePath: string) => Promise<object>, perform: (archivePath: string) => Promise<{restoreId: string, recoveryPath: string}>}}} deps
 */
export function registerRestoreRoutes(router, { restore }) {
  router.add('POST', '/restores/validate', async ({ body }) => {
    const archivePath = /** @type {{archivePath?: unknown}} */ (body)?.archivePath;
    if (typeof archivePath !== 'string' || archivePath.trim() === '') {
      throw new AppError('VALIDATION_FAILED', 'Berkas arsip wajib dipilih.', { fields: [{ field: 'archivePath', rule: 'required' }] });
    }
    return { data: await restore.validate(archivePath.trim()) };
  });

  router.add('POST', '/restores', async ({ body }) => {
    const input = /** @type {{archivePath?: unknown, confirm?: unknown}} */ (body);
    if (typeof input?.archivePath !== 'string' || input.archivePath.trim() === '') {
      throw new AppError('VALIDATION_FAILED', 'Berkas arsip wajib dipilih.', { fields: [{ field: 'archivePath', rule: 'required' }] });
    }
    if (input.confirm !== true) {
      throw new AppError('VALIDATION_FAILED', 'Pemulihan harus dikonfirmasi secara eksplisit.', { fields: [{ field: 'confirm', rule: 'required' }] });
    }
    return { status: 202, data: await restore.perform(input.archivePath.trim()) };
  });
}
