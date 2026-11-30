/**
 * `GET /purge/preview` and `POST /purge` — the fresh start (PURGE_SPEC §2–§3).
 *
 * Removes every row that exists only because someone ran a tryout, latihan or generation. The confirmation phrase is
 * not decoration: the endpoint is destructive, irreversible for append-only history, and reachable from any client, so
 * a caller must state what it is doing. Configuration is out of scope by construction — `purge.js` has no phase that
 * touches exam configs, providers, AI routing, competencies or materials.
 */

import { validationError } from '../errors.js';
import { parseBody } from '../domain/validate.js';
import { createPurgeService } from '../repositories/purge.js';

/** The phrase a fresh-start request must carry. */
export const PURGE_CONFIRMATION = 'HAPUS SEMUA DATA OPERASIONAL';

/**
 * Register the purge routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{pool: import('pg').Pool, isJobRunning?: (jobId: string | null) => boolean,
 *   logger?: {info: Function, error: Function}}} deps
 */
export function registerPurgeRoutes(router, { pool, isJobRunning = () => false, logger = console }) {
  const purge = createPurgeService({ pool, isJobRunning, logger });

  /** What a fresh start would remove, per category. Reads only. */
  router.add('GET', '/purge/preview', async () => ({ data: await purge.preview({ scope: 'all', targetIds: null }) }));

  /**
   * Remove all operational data. `confirm` must equal the documented phrase, so a stray POST cannot empty the database.
   * `allowTriggerBypass` exists because the history tables are append-only; every guard it steps over is put back to
   * its saved state before the transaction commits (PURGE_SPEC §3.2).
   */
  router.add('POST', '/purge', async ({ body }) => {
    const input = parseBody(body, [
      { name: 'confirm', required: true, kind: 'string' },
      { name: 'allowTriggerBypass', kind: 'boolean' },
    ]);
    if (input.confirm !== PURGE_CONFIRMATION) {
      throw validationError([{
        path: 'confirm',
        message: `Type "${PURGE_CONFIRMATION}" to confirm the deletion.`,
        rule: 'match',
      }]);
    }
    return { data: await purge.purge({ scope: 'all', targetIds: null, allowTriggerBypass: input.allowTriggerBypass === true }) };
  });
}
