/**
 * Operator backup CLI (DEPLOYMENT_AND_BACKUP §2): one verified archive, retention applied afterwards.
 *
 *   node scripts/backup.js                 # manual run
 *   node scripts/backup.js --mode automatic # scheduled or shutdown hook
 *
 * Reads `DATABASE_URL_SERVE ?? DATABASE_URL_APP` (never the migration URL) and `BACKUP_DIR`.
 * Exits 1 when the recorded run is `failed`, so a scheduler sees it.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.ts';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { createBackupService } from '../src/services/backup.js';
import { pgDumpTo } from '../src/services/pg-tools.js';
import { raise } from '../src/repositories/notification.js';

const mode = process.argv.includes('--mode')
  ? process.argv[process.argv.indexOf('--mode') + 1]
  : 'manual';
if (mode !== 'manual' && mode !== 'automatic') {
  console.error('Usage: node scripts/backup.js [--mode manual|automatic]');
  process.exit(2);
}

const config = loadConfig();
const pool = createPool({ ...config.pool, databaseUrl: config.databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const { readdir } = await import('node:fs/promises');
const schemaVersion = (await readdir(new URL('../prisma/migrations/', import.meta.url)))
  .filter((name) => /^\d{14}_/.test(name)).length;

try {
  const service = createBackupService({
    prisma,
    directory: config.backupDir,
    schemaVersion,
    dump: (targetPath) => pgDumpTo({ targetPath, databaseUrl: config.databaseUrl }),
    notify: ({ type, entityId, params }) => raise({ database: prisma, type, entityId, params }),
  });
  const run = await service.create({ mode });
  console.log(JSON.stringify(run, null, 2));
  process.exitCode = run.status === 'succeeded' ? 0 : 1;
} finally {
  await prisma.$disconnect();
  await pool.end();
}
