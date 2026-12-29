/**
 * Process entry point.
 *
 * Order follows DEPLOYMENT_AND_BACKUP §1.2: read configuration (a missing value
 * is a start failure with a stated remedy), take the single-instance lock, prove
 * the database answers, then serve on loopback and report ready. The start path
 * compares the applied migrations with this checkout — it never runs one:
 * migrations are an operator step under the migration role (MIGRATION_STRATEGY §7).
 */

import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from './config.js';
import { createPool, ping } from './db/pool.js';
import { assertMigrationsApplied } from './db/migrations.js';
import { createHttpServer } from './http/server.js';
import { createStaticHandler } from './http/static.js';
import { createShutdown } from './shutdown.js';
import { createOwnerAuth, OWNER_COOKIE, parseCookies } from './auth/owner.js';
import { createParticipantStore } from './auth/participant.js';
import { isAdminPath, normalisePath } from './auth/access.js';
import { AppError } from './errors.js';
import { createWriteThrottle } from './http/rate-limit.js';
import { createCache } from './http/cache.js';
import { createBackupService } from './services/backup.js';
import { pgDumpTo } from './services/pg-tools.js';
import { raise } from './repositories/notification.js';
import { readBackupSettings, writeBackupSettings } from './repositories/settings.js';
import { performRestore, validateRestore } from './services/restore.js';
import { buildRouter, createAiServices } from './routes/index.js';

/** Routes whose answer does not depend on which learner is asking. */
const PARTICIPANT_FREE_PATHS = new Set(['/bootstrap', '/health']);
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';
import { STORE_KINDS, createMemorySecretStore, createWindowsCredentialStore, defaultInstallId, platformStoreKind } from './secrets/secret-store.js';

const LOCK_NAME = 'tryoutsim-backend.lock';

/** @returns {string} the single-instance lock path */
function lockPath() {
  return join(process.env.LOCALAPPDATA ?? tmpdir(), LOCK_NAME);
}

/**
 * Acquire the single-instance lock. A second instance refuses to start rather
 * than sharing one database and one credential with the first.
 * @returns {Promise<() => Promise<void>>} release function
 */
async function acquireLock() {
  const path = lockPath();
  await mkdir(join(path, '..'), { recursive: true });

  try {
    const handle = await open(path, 'wx');
    await handle.writeFile(String(process.pid));
    await handle.close();
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;

    const owner = Number((await readFile(path, 'utf8').catch(() => '')).trim());
    if (Number.isInteger(owner) && owner > 0) {
      try {
        process.kill(owner, 0);
        throw new Error(
          `TryoutSim is already running (process ${owner}). Close it before starting another instance.`,
        );
      } catch (probe) {
        if (/** @type {NodeJS.ErrnoException} */ (probe).code === 'EPERM') {
          throw new Error(
            `TryoutSim is already running (process ${owner}). Close it before starting another instance.`,
          );
        }
        // ESRCH: the owner is gone, so the lock is stale and can be replaced.
      }
    }
    await writeFile(path, String(process.pid));
  }

  return () => rm(path, { force: true });
}

/** Entry point. */
async function main() {
  const config = loadConfig();
  const releaseLock = await acquireLock();
  const pool = createPool({ ...config.pool, databaseUrl: config.databaseUrl });

  try {
    await ping(pool);
  } catch (error) {
    await releaseLock();
    await pool.end();
    throw new Error(
      `Cannot reach the database as the application role. Is PostgreSQL 18 running and ` +
        `tryoutsim provisioned (DEPLOYMENT_AND_BACKUP §1.5)? Cause: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Fail fast on schema drift; migrations stay an operator step under the migration role.
  try {
    await assertMigrationsApplied(pool, new URL('../prisma/migrations/', import.meta.url));
  } catch (error) {
    await releaseLock();
    await pool.end();
    throw error;
  }

  // The AI domains need a Prisma client and the OS secret store; a machine whose store cannot be
  // opened still gets every other route, with `/providers` reporting `UNSUPPORTED`.
  // One Prisma client over the same pool `connect` builds, so every query stays under the app
  // role's grants. A machine whose OS secret store cannot be opened still gets every other route.
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  let secretStore;
  try {
    const kind = platformStoreKind();
    if (!STORE_KINDS.includes(kind)) throw new Error(`This platform's secret store (${kind}) is not one of the schema's store kinds.`);
    secretStore = kind === 'windows_credential_manager' ? createWindowsCredentialStore() : createMemorySecretStore();
    // Prove the store works now, not at the first provider write: a broken helper leaves every other route
    // on the memory store, which would lose a key on the next restart.
    const probeKey = 'tryoutsim-store-probe';
    await secretStore.writeVerified(`tryoutsim/probe-${process.pid}`, probeKey);
    await secretStore.delete(`tryoutsim/probe-${process.pid}`);
  } catch (error) {
    console.error(JSON.stringify({
      level: 'warn', event: 'secret_store_unavailable',
      message: error instanceof Error ? error.message : String(error),
    }));
    secretStore = createMemorySecretStore();
  }
  const ai = createAiServices({ prisma, secretStore, installId: defaultInstallId() });

  // GENERATION_JOBS §5: reconcile jobs a previous process left `queued`/`running` before reporting ready. The service
  // owns this call; without it a crashed job stays `running` forever and cannot be retried.
  try {
    const inspection = await ai.generation.inspectOnStart();
    if (inspection.resumed.length > 0 || inspection.interrupted.length > 0) {
      console.log(JSON.stringify({ level: 'info', event: 'generation_inspected', ...inspection }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      level: 'warn', event: 'generation_inspection_failed',
      message: error instanceof Error ? error.message : String(error),
    }));
  }

  // DEPLOYMENT_AND_BACKUP §2: archives live in the folder the operator chose, and the schema version is the
  // number of migrations this checkout ships, so an archive names the schema it came from.
  const schemaVersion = (await readdir(new URL('../prisma/migrations/', import.meta.url))).filter((name) => /^\d{14}_/.test(name)).length;
  const notify = ({ type, entityId, params }) => raise({ database: prisma, type, entityId, params });
  const backup = createBackupService({
    prisma,
    directory: resolve(config.backupDir),
    schemaVersion,
    dump: (targetPath) => pgDumpTo({ targetPath, databaseUrl: config.databaseUrl }),
    notify,
  });
  const backupSettings = {
    read: () => readBackupSettings(prisma, { folder: resolve(config.backupDir), dataLocation: resolve(process.env.APP_DATA_DIR ?? '.') }),
    save: (input) => writeBackupSettings(prisma, input, () => new Date().toISOString()),
  };
  const restore = {
    validate: async (archivePath) => {
      const current = await backupSettings.read();
      return validateRestore({ archivePath, archiveRoot: current.folder, schemaVersion });
    },
    perform: async (archivePath) => {
      // An unset RESTORE_DATABASE_URL keeps the documented rule: the serving process never holds the owner role.
      if (config.restoreDatabaseUrl === null) {
        throw new AppError('UNSUPPORTED', 'Pemulihan lewat API dinonaktifkan. Hentikan aplikasi lalu jalankan backend/scripts/restore.js.');
      }
      const current = await backupSettings.read();
      return performRestore({
        archivePath,
        archiveRoot: current.folder,
        databaseUrl: config.restoreDatabaseUrl,
        directory: current.folder,
        schemaVersion,
        prisma,
        notify,
      });
    },
  };
  const ownerAuth = createOwnerAuth({ prisma });
  const participants = createParticipantStore({ prisma, secure: config.cookieSecure });
  const writes = createWriteThrottle();
  // A rotated cookie must not buy a fresh write bucket or an unlimited number of participant rows (SEC-07). The global
  // bucket covers identity rotation, and minting is capped because one learner profile is created per browser. The
  // burst covers a QA sweep with fresh profiles; past it, a rotated cookie creates nothing and answers 429.
  const allWrites = createWriteThrottle({ ratePerSecond: 60, burst: 300, maxKeys: 1 });
  const mints = createWriteThrottle({ ratePerSecond: 1 / 60, burst: 120, maxKeys: 1 });
  // One snapshot entry: /bootstrap is the slow read, and every successful write clears it (onMutation below).
  const bootstrapCache = createCache({ ttlMs: 15_000, max: 4 });
  const router = buildRouter({
    pool,
    prisma,
    providerStore: ai.providerStore,
    generation: ai.generation,
    purge: true,
    isJobRunning: ai.isJobRunning,
    ownerAuth,
    cookieSecure: config.cookieSecure,
    backup,
    backupSettings,
    restore,
    bootstrapCache,
  });
  // AUD-20: one origin for the UI and the API. The built frontend is served here when it exists, so a reload of a
  // client-side route and every `/api/v1` call stay same-site and need no CORS grant.
  const uiRoot = resolve(process.env.UI_DIR ?? join(import.meta.dirname, '..', '..', 'frontend', 'dist'));
  const serveStatic = await stat(join(uiRoot, 'index.html'))
    .then(() => createStaticHandler({ root: uiRoot }))
    .catch(() => null);
  const server = createHttpServer({
    router,
    onMutation: () => bootstrapCache.clear(),
    serveStatic,
    authorize: async (req, res, method, path) => {
      if (isAdminPath(method, path)) {
        return ownerAuth.authenticate(parseCookies(req.headers.cookie)[OWNER_COOKIE] ?? null);
      }
      // A learner is identified, never authenticated (AUD-136): the cookie is issued on the first learner request.
      // Reads that carry no learner identity skip the cookie round-trip: /bootstrap is a global snapshot and the
      // cheapest page load must not wait on a remote participant lookup.
      // A trailing slash must not turn a free path into an identity lookup (INFO-03).
      if (!path.startsWith('/auth/') && !PARTICIPANT_FREE_PATHS.has(normalisePath(path))) {
        const { participantId, setCookie } = await participants.resolve(req.headers.cookie, {
          beforeIssue: () => {
            if (!mints.take('mint')) {
              throw new AppError('RATE_LIMITED', 'Too many new learners are being created. Retry shortly.', { retryAfterMs: 60_000 });
            }
          },
        });
        if (setCookie !== null) res.setHeader('set-cookie', setCookie);
        /** @type {any} */ (req).participantId = participantId;
        // Reads stay free; a write is capped per learner and globally, so dropping the cookie cannot reset the cap.
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !(allWrites.take('global') && writes.take(participantId))) {
          throw new AppError('RATE_LIMITED', 'Too many writes from this learner. Retry shortly.', { retryAfterMs: 1_000 });
        }
      }
      return true;
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve(undefined));
  });

  console.log(JSON.stringify({
    level: 'info', event: 'ready', host: config.host, port: config.port,
    ui: serveStatic === null ? 'api-only' : uiRoot,
  }));

  const shutdown = createShutdown({
    server,
    prisma,
    pool,
    generation: ai.generation,
    releaseLock,
    exit: (code) => process.exit(code),
  });
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(JSON.stringify({
    level: 'fatal', event: 'start_failed', message: error instanceof Error ? error.message : String(error),
  }));
  process.exit(1);
});
