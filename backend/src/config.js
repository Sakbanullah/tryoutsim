/**
 * Process configuration, read once at start from the environment.
 *
 * Nothing here has a fallback that would let the app run in a degraded mode: a
 * missing connection variable is a start failure with a stated remedy
 * (docs/architecture/DEPLOYMENT_AND_BACKUP.md §1.5). Credentials are never read
 * from a file in the repository and never logged.
 */

/** Read a required environment variable, failing the start when it is absent. */
function required(name) {
  // A Windows environment file written with CRLF leaves a trailing CR; a URL or role name must not carry it.
  const value = process.env[name]?.replace(/[\r\n]/g, '').trim();
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. See docs/architecture/DEPLOYMENT_AND_BACKUP.md §1.5 ` +
        `for the one-time database provisioning steps.`,
    );
  }
  return value;
}

/** The only bind addresses the product supports: loopback, no remote access (AUTHENTICATION.md §3, SECURITY §2). */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * Read `HOST`, refusing anything but loopback. Remote access requires an access token and a host allowlist first
 * (AUTHENTICATION.md §3); until those exist, binding to `0.0.0.0` would publish the unauthenticated API to the LAN.
 * @returns {string}
 */
function loopbackHost() {
  const value = process.env.HOST ?? '127.0.0.1';
  if (!LOOPBACK_HOSTS.has(value)) {
    throw new Error(
      `HOST must be 127.0.0.1 or localhost until remote access is controlled by a token and host allowlist ` +
        `(docs/backend/AUTHENTICATION.md §3); got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

/** Read an optional integer environment variable with a documented default. */
function integer(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}.`);
  }
  return value;
}

/**
 * Build the runtime configuration.
 *
 * The app connects through `DATABASE_URL_APP` (normally `tryoutsim_app`). `tryoutsim_migrator` and the migration URL
 * (`DATABASE_URL`) are deliberately not read here, so the serving process cannot run a migration even by accident.
 * Pointing `DATABASE_URL_APP` at another role is an operator decision made in the environment, not in this file.
 *
 * Pool values follow SCHEMA_CONTRACT_REVIEW §3: a bounded pool and a finite
 * connect timeout, because `pg`'s default connect timeout is "wait forever".
 *
 * `prismaTransactionTimeoutMs` overrides Prisma's 5 s default for interactive transactions; the default
 * is unchanged, but a network database needs a larger window than a loopback one (the DB test suite sets it).
 *
 * @returns {{port: number, host: string, cookieSecure: boolean, backupDir: string, restoreDatabaseUrl: string | null, databaseUrl: string, pool: {max: number, connectionTimeoutMillis: number, statementTimeoutMs: number, idleInTransactionTimeoutMs: number}, prismaTransactionTimeoutMs: number}}
 */
export function loadConfig() {
  return {
    host: loopbackHost(),
    port: integer('PORT', 4317),
    // A TLS deployment sets COOKIE_SECURE=true; loopback HTTP leaves it off so the browser stores the cookie.
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    // DEPLOYMENT_AND_BACKUP §2.2: the folder the user chooses for archives.
    backupDir: process.env.BACKUP_DIR ?? 'backups',
    // Restore is the only operation that needs the table owner. It stays opt-in so the serving process cannot
    // migrate by accident (MIGRATION_STRATEGY §7); unset, POST /restores answers UNSUPPORTED.
    restoreDatabaseUrl: process.env.RESTORE_DATABASE_URL ?? null,
    // The role is the operator's choice (SECRETS.md §2): `tryoutsim_app` for the normal least-privilege run; the
    // table owner is needed only for the one operation that must suspend an append-only guard, the bulk purge.
    databaseUrl: process.env.DATABASE_URL_SERVE?.replace(/[\r\n]/g, '').trim() || required('DATABASE_URL_APP'),
    pool: {
      // 20 connections serves the 500-learner target with short transactions; the operator can raise it (PGPOOL_MAX).
      max: integer('PGPOOL_MAX', 20),
      connectionTimeoutMillis: integer('PGPOOL_CONNECT_TIMEOUT_MS', 5000),
      statementTimeoutMs: integer('PG_STATEMENT_TIMEOUT_MS', 30000),
      idleInTransactionTimeoutMs: integer('PG_IDLE_IN_TX_TIMEOUT_MS', 15000),
    },
    prismaTransactionTimeoutMs: integer('PRISMA_TX_TIMEOUT_MS', 5000),
  };
}
