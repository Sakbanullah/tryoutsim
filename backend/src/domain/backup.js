/**
 * Backup archive contracts (DEPLOYMENT_AND_BACKUP §2–§3). Pure helpers only: naming, the manifest a
 * verified archive carries, the compatibility rules a restore applies before writing, and the
 * retention plan. Filesystem and process work lives in the service; this module is testable alone.
 *
 * The archive is `pg_dump` plain SQL with one leading comment line carrying the manifest, so a plain
 * `psql --single-transaction` restores it and a reader can see what it is before opening it.
 */

import { createHash } from 'node:crypto';

/** psql meta-commands a genuine plain dump may carry; anything else is refused before it can run. */
const ALLOWED_META_COMMANDS = new Set(['\\.', '\\restrict', '\\unrestrict', '\\connect']);

/**
 * SHA-256 of a dump body, the value `buildManifest` records.
 * @param {string} sql
 * @returns {string}
 */
export function archiveChecksum(sql) {
  return createHash('sha256').update(sql).digest('hex');
}

/** Tables a restorable archive must create (DEPLOYMENT_AND_BACKUP §2.1: database contents). */
export const REQUIRED_TABLES = Object.freeze([
  'exam_config', 'question', 'package', 'package_version', 'session', 'session_snapshot',
  'answer_sheet', 'score_result', 'provider', 'notification', 'material', 'material_version',
]);

/** The comment prefix that carries the manifest. */
export const MANIFEST_PREFIX = '-- tryoutsim-backup: ';

/** Retention defaults (DEPLOYMENT_AND_BACKUP §2.3). */
export const RETENTION = Object.freeze({ keep: 7, maxAgeDays: 30 });

/**
 * A stable file name; the timestamp is UTC and sortable, the mode is part of it so retention can tell
 * automatic from manual without opening the file.
 * @param {{at: number, mode: 'automatic' | 'manual'}} input
 * @returns {string}
 */
export function backupFileName({ at, mode }) {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `tryoutsim-${stamp}-${mode}.sql`;
}

/**
 * The manifest written at the top of every archive.
 * @param {{schemaVersion: number, createdAt: string, sha256: string, bytes: number, format: 'plain-sql'}} input
 * @returns {object}
 */
export function buildManifest({ schemaVersion, createdAt, sha256, bytes, format }) {
  return { kind: 'tryoutsim-backup', version: 1, format, schemaVersion, createdAt, sha256, bytes, tables: [...REQUIRED_TABLES] };
}

/**
 * Put the manifest before a dump. A leading `--` line keeps the file valid SQL.
 * @param {object} manifest
 * @param {string} sql
 * @returns {string}
 */
export function withManifest(manifest, sql) {
  return `${MANIFEST_PREFIX}${JSON.stringify(manifest)}\n${sql}`;
}

/**
 * Read the manifest from an archive, or `null` when absent/unreadable.
 * @param {string} text
 * @returns {object | null}
 */
export function readManifest(text) {
  if (!text.startsWith(MANIFEST_PREFIX)) return null;
  const line = text.slice(MANIFEST_PREFIX.length, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  try {
    const parsed = JSON.parse(line);
    return parsed?.kind === 'tryoutsim-backup' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Compatibility validation before any write (DEPLOYMENT_AND_BACKUP §3 step 2). A downgrade is refused,
 * a missing table is refused, and a dump whose body does not create them is refused even if the
 * manifest claims otherwise. The body must match the manifest checksum and size, and may carry only
 * the meta-commands a plain `pg_dump` emits: `psql --file` runs `\!`, `\o`, `\copy … program` as well,
 * so an archive that was edited after it was written is not trusted.
 * @param {{text: string, currentSchemaVersion: number}} input
 * @returns {{ok: true, manifest: object} | {ok: false, reason: string}}
 */
export function validateArchive({ text, currentSchemaVersion }) {
  const manifest = readManifest(text);
  if (manifest === null) return { ok: false, reason: 'manifest_unreadable' };
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1) return { ok: false, reason: 'schema_version_unknown' };
  if (manifest.schemaVersion > currentSchemaVersion) return { ok: false, reason: 'archive_newer_than_app' };
  const body = text.slice(text.indexOf('\n') + 1);
  if (typeof manifest.sha256 !== 'string' || manifest.sha256 !== archiveChecksum(body)) {
    return { ok: false, reason: 'archive_checksum_mismatch' };
  }
  if (!Number.isInteger(manifest.bytes) || manifest.bytes !== Buffer.byteLength(body, 'utf8')) {
    return { ok: false, reason: 'archive_size_mismatch' };
  }
  for (const line of body.split('\n')) {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith('\\')) continue;
    if (!ALLOWED_META_COMMANDS.has(trimmed.split(/\s+/, 1)[0])) return { ok: false, reason: 'archive_meta_command' };
  }
  if (/^\s*copy\b.*\bprogram\b/im.test(body)) return { ok: false, reason: 'archive_copy_program' };
  for (const table of REQUIRED_TABLES) {
    // A real statement, not a name inside a comment: pg_dump qualifies each table and quotes only when needed.
    if (!new RegExp(`^CREATE TABLE (?:IF NOT EXISTS )?public\\."?${table}"? \\(`, 'm').test(body)) {
      return { ok: false, reason: `table_missing:${table}` };
    }
  }
  // pg_dump 18 ends with `\unrestrict <key>`; older releases end with the completion comment. Accept both.
  const lastLine = body.trimEnd().split('\n').at(-1) ?? '';
  if (lastLine !== '-- PostgreSQL database dump complete' && !lastLine.startsWith('\\unrestrict ')) {
    return { ok: false, reason: 'dump_incomplete' };
  }
  return { ok: true, manifest };
}

/**
 * Which automatic archives to delete (DEPLOYMENT_AND_BACKUP §2.3): keep the newest `keep`, drop any
 * older than `maxAgeDays`. Manual archives are never in the plan.
 * @param {{name: string, mode: 'automatic' | 'manual', mtimeMs: number}[]} files
 * @param {{keep?: number, maxAgeDays?: number, now: number}} options
 * @returns {string[]} names to delete
 */
export function prunePlan(files, { keep = RETENTION.keep, maxAgeDays = RETENTION.maxAgeDays, now }) {
  const automatic = files.filter((file) => file.mode === 'automatic').sort((a, b) => b.mtimeMs - a.mtimeMs);
  const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
  return automatic
    .filter((file, index) => index >= keep || file.mtimeMs < cutoff)
    .map((file) => file.name);
}
