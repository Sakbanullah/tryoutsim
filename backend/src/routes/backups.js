/**
 * `GET /backups` and `POST /backups` (DEPLOYMENT_AND_BACKUP §2.2, API_ENDPOINTS §10). Owner-only by the
 * admin policy: a backup path is a management surface, and only the owner triggers one.
 */

/**
 * Register the routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{backup: {create: (input: {mode: string}) => Promise<object>, list: () => Promise<object[]>}}} deps
 */
export function registerBackupRoutes(router, { backup, settings }) {
  /**
   * The client contract (`BackupRecord` in FRONTEND_DATA_CONTRACTS) names `createdAt`/`reason`/`sizeBytes`;
   * the row's own names stay internal.
   * @param {any} row
   */
  const toRecord = (row) => ({
    id: row.id,
    createdAt: row.startedAt,
    status: row.status,
    reason: row.failureReason,
    sizeBytes: row.fileSizeBytes ?? 0,
  });

  router.add('GET', '/backups', async () => ({ data: { items: (await backup.list()).map(toRecord) } }));

  router.add('POST', '/backups', async ({ body }) => {
    const mode = /** @type {{mode?: string} | undefined} */ (body)?.mode ?? 'manual';
    const current = settings === undefined ? null : await settings.read();
    const run = await backup.create({
      mode,
      ...(current === null ? {} : { directory: current.folder, retention: { keep: current.keepLastN, maxAgeDays: current.maxAgeDays } }),
    });
    // A failed run is recorded and reported with 202: the request succeeded, the backup did not.
    return { status: 202, data: toRecord(run) };
  });
}
