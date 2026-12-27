/**
 * Restore validation and execution (DEPLOYMENT_AND_BACKUP §3). Validation never writes; execution keeps a
 * recovery dump of the live database first and loads the archive in one transaction, so a failing
 * statement leaves the previous data intact.
 */

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors.js';
import { validateArchive } from '../domain/backup.js';
import { pgDumpTo, psqlRestore } from './pg-tools.js';
import { assertReservedFile, reserveFile } from './exclusive-file.js';

/** The reason code a client shows for a refused archive (VALIDATION.md restore rows). */
const REASON_MESSAGE = {
  manifest_unreadable: 'Manifest arsip tidak terbaca.',
  schema_version_unknown: 'Versi skema arsip tidak dikenal.',
  archive_newer_than_app: 'Arsip dibuat oleh versi aplikasi yang lebih baru.',
  archive_checksum_mismatch: 'Isi arsip tidak cocok dengan checksum di manifest.',
  archive_size_mismatch: 'Ukuran isi arsip tidak cocok dengan manifest.',
  archive_meta_command: 'Arsip memuat perintah psql yang tidak diizinkan.',
  archive_copy_program: 'Arsip memuat COPY ... PROGRAM yang tidak diizinkan.',
  dump_incomplete: 'Arsip tidak lengkap.',
  archive_outside_folder: 'Arsip harus berada di folder cadangan yang dikonfigurasi.',
  archive_not_file: 'Arsip harus berupa satu berkas biasa.',
  archive_too_large: 'Arsip melebihi batas ukuran.',
  archive_root_unavailable: 'Folder cadangan tidak tersedia.',
  archive_unreadable: 'Berkas arsip tidak ditemukan atau tidak bisa dibaca.',
};

/** An archive larger than this is refused before it is read, so a large file cannot exhaust memory. */
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

/**
 * Resolve a client-supplied archive path against the configured backup folder. A path outside it, a UNC or device
 * path, a directory and an oversized file are refused before any read: `psql --file` runs whatever it is given.
 * @param {{archivePath: string, archiveRoot: string, fileSystem?: typeof fs}} input
 * @returns {Promise<{ok: true, path: string} | {ok: false, reason: string}>}
 */
export async function confineArchive({ archivePath, archiveRoot, fileSystem = fs }) {
  const raw = typeof archivePath === 'string' ? archivePath.trim() : '';
  if (raw === '' || /^[\\/]{2}/.test(raw) || !path.isAbsolute(raw)) return { ok: false, reason: 'archive_outside_folder' };
  const root = await fileSystem.realpath(archiveRoot).catch(() => null);
  if (root === null) return { ok: false, reason: 'archive_root_unavailable' };
  const resolved = await fileSystem.realpath(raw).catch(() => null);
  if (resolved === null) return { ok: false, reason: 'archive_unreadable' };
  const inside = process.platform === 'win32'
    ? resolved.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`)
    : resolved.startsWith(`${root}${path.sep}`);
  if (!inside) return { ok: false, reason: 'archive_outside_folder' };
  const info = await fileSystem.stat(resolved).catch(() => null);
  if (info === null || !info.isFile()) return { ok: false, reason: 'archive_not_file' };
  if (info.size > MAX_ARCHIVE_BYTES) return { ok: false, reason: 'archive_too_large' };
  return { ok: true, path: resolved };
}

/**
 * Validate an archive without writing anything (POST /restores/validate).
 * @param {{archivePath: string, archiveRoot: string, schemaVersion: number, fs?: typeof fs}} input
 * @returns {Promise<{compatible: boolean, schemaVersion: string, checks: {name: string, passed: boolean, message?: string}[]}>}
 */
export async function validateRestore({ archivePath, archiveRoot, schemaVersion, fs: fileSystem = fs }) {
  const confined = await confineArchive({ archivePath, archiveRoot, fileSystem });
  if (!confined.ok) {
    return {
      compatible: false,
      schemaVersion: '0',
      checks: [{
        name: confined.reason === 'archive_unreadable' ? 'readable' : 'location',
        passed: false,
        message: REASON_MESSAGE[confined.reason] ?? 'Berkas arsip ditolak.',
      }],
    };
  }
  let text;
  try {
    text = await fileSystem.readFile(confined.path, 'utf8');
  } catch {
    return {
      compatible: false,
      schemaVersion: '0',
      checks: [{ name: 'readable', passed: false, message: 'Berkas arsip tidak ditemukan atau tidak bisa dibaca.' }],
    };
  }
  const result = validateArchive({ text, currentSchemaVersion: schemaVersion });
  const checks = [
    { name: 'readable', passed: true },
    { name: 'manifest', passed: result.ok || result.reason !== 'manifest_unreadable' },
    { name: 'schema', passed: result.ok || !['schema_version_unknown', 'archive_newer_than_app'].includes(result.reason) },
    { name: 'integrity', passed: result.ok || !['table_missing', 'dump_incomplete'].includes(String(result.reason).split(':')[0]) },
  ];
  if (!result.ok) {
    checks.push({ name: 'compatibility', passed: false, message: REASON_MESSAGE[result.reason] ?? `Arsip ditolak: ${result.reason}` });
  }
  return {
    compatible: result.ok,
    schemaVersion: result.ok ? String(result.manifest.schemaVersion) : '0',
    checks,
  };
}

/**
 * Replace the database from an archive (POST /restores). The caller has confirmed explicitly.
 * @param {object} input
 * @param {string} input.archivePath
 * @param {string} input.archiveRoot the configured backup folder the archive must live in
 * @param {string} input.databaseUrl
 * @param {string} input.directory recovery-dump folder
 * @param {number} input.schemaVersion
 * @param {any} input.prisma
 * @param {(event: {type: string, entityId: string, params: Record<string, string|number>}) => Promise<void>} input.notify
 * @param {() => number} [input.now]
 * @returns {Promise<{restoreId: string, recoveryPath: string}>}
 */
export async function performRestore({ archivePath, archiveRoot, databaseUrl, directory, schemaVersion, prisma, notify, now = Date.now }) {
  const confined = await confineArchive({ archivePath, archiveRoot });
  if (!confined.ok) {
    throw new AppError('VALIDATION_FAILED', REASON_MESSAGE[confined.reason] ?? 'Berkas arsip ditolak.', {
      fields: [{ field: 'archivePath', rule: confined.reason }],
    });
  }
  const text = await fs.readFile(confined.path, 'utf8').catch(() => {
    throw new AppError('VALIDATION_FAILED', 'Berkas arsip tidak bisa dibaca.', { fields: [{ field: 'archivePath', rule: 'readable' }] });
  });
  const result = validateArchive({ text, currentSchemaVersion: schemaVersion });
  if (!result.ok) {
    throw new AppError('VALIDATION_FAILED', REASON_MESSAGE[result.reason] ?? `Arsip ditolak: ${result.reason}`, {
      fields: [{ field: 'archivePath', rule: result.reason }],
    });
  }

  await fs.mkdir(directory, { recursive: true });
  const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const recoveryPath = path.join(directory, `tryoutsim-pre-restore-${stamp}.sql`);
  const reserved = await reserveFile(recoveryPath);
  await pgDumpTo({ targetPath: recoveryPath, databaseUrl });
  await assertReservedFile(recoveryPath, reserved);
  await psqlRestore({ archivePath: confined.path, databaseUrl });

  const restoreId = `rst_${randomUUID()}`;
  await notify({ type: 'restore_completed', entityId: restoreId, params: { archive: path.basename(archivePath) } }).catch(() => undefined);
  return { restoreId, recoveryPath };
}
