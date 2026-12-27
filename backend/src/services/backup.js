/**
 * Backup service (DEPLOYMENT_AND_BACKUP §2). One run dumps the database to a temporary file, wraps it
 * with a manifest, verifies it (checksum, schema version, required tables, complete dump), and only
 * then renames it into place and records the run. A failed run records `failed` with the reason and
 * raises `backup_failed`; a successful one raises `backup_succeeded` and prunes automatic archives
 * afterwards, never before.
 *
 * `dump(targetPath)` is injected so the service is testable without PostgreSQL binaries; the CLI binds
 * it to `pg_dump`.
 */

import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppError, conflict } from '../errors.js';
import { backupFileName, buildManifest, prunePlan, validateArchive, withManifest } from '../domain/backup.js';
import { assertReservedFile, reserveFile } from './exclusive-file.js';

/** Archive mode values the record accepts. */
const MODES = new Set(['automatic', 'manual']);

/**
 * Build the backup service.
 * @param {object} deps
 * @param {any} deps.prisma
 * @param {string} deps.directory absolute backup folder
 * @param {number} deps.schemaVersion current applied migration count
 * @param {(targetPath: string) => Promise<void>} deps.dump writes a plain SQL dump to `targetPath`
 * @param {() => number} [deps.now]
 * @param {typeof fs} [deps.fs]
 * @param {(event: {type: string, entityId: string, params: Record<string, string|number>}) => Promise<void>} [deps.notify]
 * @returns {{create: (input: {mode: string}) => Promise<object>, list: () => Promise<object[]>}}
 */
export function createBackupService({ prisma, directory, schemaVersion, dump, now = Date.now, fs: fileSystem = fs, notify }) {
  let running = false;

  /** Raise a notification without making its failure break the recorded outcome. */
  async function notifySafely(event) {
    if (notify === undefined) return;
    await notify(event).catch(() => undefined);
  }

  /** Record one run; the row is the authoritative state, the notification only points at it. */
  async function record({ mode, startedAt, status, filePath, bytes, reason }) {
    const row = {
      id: `bkp_${randomUUID()}`,
      mode,
      startedAt,
      finishedAt: new Date(now()).toISOString(),
      status,
      filePath: filePath ?? null,
      fileSizeBytes: bytes ?? null,
      failureReason: reason ?? null,
      schemaVersion,
    };
    await prisma.backupRecord.create({ data: row });
    return row;
  }

  /**
   * Delete the automatic archives the retention plan names, after a verified run only.
   * @param {number} at
   * @param {string} folder
   * @param {{keep?: number, maxAgeDays?: number}} retention
   */
  async function prune(at, folder, retention) {
    const names = await fileSystem.readdir(folder).catch(() => []);
    const automatic = names.filter((name) => /^tryoutsim-\d{8}T\d{6}Z-automatic\.sql$/.test(name));
    const files = await Promise.all(automatic.map(async (name) => ({
      name,
      mode: /** @type {'automatic'} */ ('automatic'),
      mtimeMs: (await fileSystem.stat(path.join(folder, name))).mtimeMs,
    })));
    for (const name of prunePlan(files, { ...retention, now: at })) {
      await fileSystem.rm(path.join(folder, name), { force: true });
    }
  }

  /**
   * Run one backup (manual or automatic). Concurrent runs are refused: the folder and `pg_dump`
   * must never produce two archives at once (DEPLOYMENT_AND_BACKUP §2.2).
   * @param {{mode?: string}} [input]
   * @returns {Promise<object>} the recorded run
   */
  async function create({ mode = 'manual', directory: folder = directory, retention = {} } = {}) {
    if (!MODES.has(mode)) throw new AppError('VALIDATION_FAILED', 'Unknown backup mode.', { fields: [{ field: 'mode', rule: 'one_of' }] });
    if (running) throw conflict('backup', 'backup_in_progress', 'A backup is already running.');

    running = true;
    const startedAt = new Date(now()).toISOString();
    const name = backupFileName({ at: now(), mode: /** @type {'automatic'|'manual'} */ (mode) });
    const target = path.join(folder, name);
    const temporary = `${target}.part`;
    try {
      await fileSystem.mkdir(folder, { recursive: true });
      // Reserve the predictable `.part` name so a planted link cannot redirect the dump; the identity check
      // catches a swap between the reservation and pg_dump's write (SEC-17).
      const reserved = await reserveFile(temporary);
      await dump(temporary);
      await assertReservedFile(temporary, reserved);
      const sql = await fileSystem.readFile(temporary, 'utf8');
      if (sql.trim().length === 0) throw new Error('pg_dump wrote an empty archive');
      const sha256 = createHash('sha256').update(sql).digest('hex');
      const bytes = Buffer.byteLength(sql, 'utf8');
      const manifest = buildManifest({ schemaVersion, createdAt: startedAt, sha256, bytes, format: 'plain-sql' });
      const wrapped = withManifest(manifest, sql);
      await fileSystem.writeFile(temporary, wrapped, 'utf8');

      const check = validateArchive({ text: await fileSystem.readFile(temporary, 'utf8'), currentSchemaVersion: schemaVersion });
      if (!check.ok) throw new Error(`archive verification failed: ${check.reason}`);
      await fileSystem.rename(temporary, target);

      const row = await record({ mode, startedAt, status: 'succeeded', filePath: target, bytes: Buffer.byteLength(wrapped, 'utf8') });
      await prune(now(), folder, retention);
      await notifySafely({ type: 'backup_succeeded', entityId: row.id, params: { fileName: name, fileSizeBytes: row.fileSizeBytes ?? 0 } });
      return row;
    } catch (error) {
      await fileSystem.rm(temporary, { force: true }).catch(() => undefined);
      const reason = error instanceof Error ? error.message : String(error);
      const row = await record({ mode, startedAt, status: 'failed', reason });
      await notifySafely({ type: 'backup_failed', entityId: row.id, params: { reason } });
      return row;
    } finally {
      running = false;
    }
  }

  /**
   * The recorded runs, newest first, for the settings screen.
   * @returns {Promise<object[]>}
   */
  function list() {
    return prisma.backupRecord.findMany({ orderBy: { startedAt: 'desc' }, take: 50 });
  }

  return { create, list };
}
