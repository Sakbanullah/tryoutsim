/**
 * Operator restore CLI (DEPLOYMENT_AND_BACKUP §3): validate the archive, keep a recovery dump of the
 * live database, then load the archive in one transaction. A refused validation writes nothing.
 *
 *   node scripts/restore.js --file backups/tryoutsim-…-manual.sql --confirm
 *
 * Runs as the migration role (`DATABASE_URL`), which owns the schema; never as the serving role.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.ts';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { performRestore, validateRestore } from '../src/services/restore.js';
import { raise } from '../src/repositories/notification.js';

const args = process.argv.slice(2);
const fileIndex = args.indexOf('--file');
const archivePath = fileIndex === -1 ? null : args[fileIndex + 1];
if (archivePath === null || !args.includes('--confirm')) {
  console.error('Usage: node scripts/restore.js --file <archive.sql> --confirm');
  console.error('The confirmation is required because a restore replaces every record.');
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL (the migration role) must be set: a restore owns the schema.');
  process.exit(2);
}

const config = loadConfig();
const schemaVersion = (await readdir(new URL('../prisma/migrations/', import.meta.url)))
  .filter((name) => /^\d{14}_/.test(name)).length;

const archiveRoot = path.resolve(config.backupDir);
const check = await validateRestore({ archivePath, archiveRoot, schemaVersion });
if (!check.compatible) {
  console.error(`Refused: ${check.checks.at(-1)?.message ?? 'archive is not compatible'}. The live database was not touched.`);
  process.exit(1);
}
console.log(JSON.stringify({
  event: 'restore_preview',
  archive: path.resolve(archivePath),
  archiveSchemaVersion: check.schemaVersion,
  currentSchemaVersion: schemaVersion,
  replaces: ['database contents', 'configs', 'packages', 'materials', 'settings'],
  keeps: ['provider API keys (OS secure storage)', 'logs'],
}, null, 2));

const pool = createPool({ ...config.pool, databaseUrl: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
try {
  const result = await performRestore({
    archivePath,
    archiveRoot,
    databaseUrl: process.env.DATABASE_URL,
    directory: config.backupDir,
    schemaVersion,
    prisma,
    notify: ({ type, entityId, params }) => raise({ database: prisma, type, entityId, params }),
  });
  console.log(JSON.stringify({ event: 'restore_completed', ...result }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ event: 'restore_failed', reason: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  await pool.end();
}
