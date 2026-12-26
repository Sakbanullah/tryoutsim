/**
 * `GET /settings/backup` and `PUT /settings/backup` (DEPLOYMENT_AND_BACKUP §2.3, VALIDATION.md). The folder
 * must be absolute, exist and be writable, so a backup cannot be configured to a path that will fail later;
 * retention ranges are the documented ones.
 */

import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../errors.js';

/**
 * Register the settings routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{settings: {read: () => Promise<object>, save: (input: {folder: string, keepLastN: number, maxAgeDays: number}) => Promise<void>}}} deps
 */
export function registerSettingsRoutes(router, { settings }) {
  router.add('GET', '/settings/backup', async () => ({ data: await settings.read() }));

  router.add('PUT', '/settings/backup', async ({ body }) => {
    const input = /** @type {{folder?: unknown, keepLastN?: unknown, maxAgeDays?: unknown}} */ (body);
    /** @type {{field: string, rule: string}[]} */
    const fields = [];
    const folder = typeof input?.folder === 'string' ? input.folder.trim() : '';
    if (!path.isAbsolute(folder)) {
      fields.push({ field: 'folder', rule: 'absolute_path' });
    } else {
      const available = await stat(folder).then((info) => info.isDirectory()).catch(() => false);
      if (!available) {
        fields.push({ field: 'folder', rule: 'folder_unavailable' });
      } else {
        const writable = await access(folder, constants.W_OK).then(() => true).catch(() => false);
        if (!writable) fields.push({ field: 'folder', rule: 'folder_unavailable' });
      }
    }
    for (const [field, max] of /** @type {const} */ ([['keepLastN', 365], ['maxAgeDays', 3650]])) {
      const value = /** @type {Record<string, unknown>} */ (input ?? {})[field];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
        fields.push({ field, rule: 'int_range' });
      }
    }
    if (fields.length > 0) {
      throw new AppError('VALIDATION_FAILED', 'Periksa kembali pengaturan cadangan.', { fields });
    }
    await settings.save({
      folder,
      keepLastN: /** @type {number} */ (input.keepLastN),
      maxAgeDays: /** @type {number} */ (input.maxAgeDays),
    });
    return { data: await settings.read() };
  });
}
