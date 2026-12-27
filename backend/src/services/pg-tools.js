/**
 * PostgreSQL client binaries (DEPLOYMENT_AND_BACKUP §2–§3): `pg_dump` for the archive and `psql` for
 * the restore. The role password travels in `PGPASSWORD` of the child, never in the argument list a
 * local process could read back (SEC-16); the URL itself is never logged.
 */

import { spawn } from 'node:child_process';

/** A connection URL from an environment value: a stray CR/LF from a Windows batch file would corrupt the db name. */
function connectionString(value) {
  return String(value).replace(/[\r\n]/g, '').trim();
}

/**
 * Split a connection URL into the URL without its password and the password itself. `psql`/`pg_dump` read the
 * password from `PGPASSWORD`, so it does not appear in argv (SEC-16); an unparsable URL is passed through intact.
 * @param {string} value
 * @returns {{url: string, password: string}}
 */
function splitPassword(value) {
  const cleaned = connectionString(value);
  let url;
  try {
    url = new URL(cleaned);
  } catch {
    return { url: cleaned, password: '' };
  }
  if (url.password === '') return { url: cleaned, password: '' };
  const password = decodeURIComponent(url.password);
  url.password = '';
  return { url: url.toString(), password };
}

/**
 * Run a client binary and resolve when it exits 0, rejecting with its stderr otherwise.
 * @param {string} command
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {typeof spawn} spawnImpl
 * @returns {Promise<void>}
 */
function run(command, args, env, spawnImpl) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, { stdio: ['ignore', 'ignore', 'pipe'], env });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => reject(new Error(`${command} could not start: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}: ${stderr.trim().slice(0, 500) || 'no output'}`));
    });
  });
}

/**
 * The child environment and argument tail for one client run: the password (when the URL has one) is removed from
 * the URL and supplied through `PGPASSWORD`.
 * @param {string} databaseUrl
 * @returns {{connection: string, env: NodeJS.ProcessEnv}}
 */
function target(databaseUrl) {
  const { url, password } = splitPassword(databaseUrl);
  return {
    connection: url,
    env: password === '' ? process.env : { ...process.env, PGPASSWORD: password },
  };
}

/**
 * Write a plain SQL dump to `targetPath`. `--no-owner`/`--no-privileges` keep the archive machine
 * independent (the roles of another machine are not restored); `--clean --if-exists` makes the archive
 * replace the current objects instead of colliding with them; the format is plain because the restore
 * is a single `psql --single-transaction`.
 * @param {{targetPath: string, databaseUrl: string, command?: string, spawn?: typeof spawn}} input
 * @returns {Promise<void>}
 */
export function pgDumpTo({ targetPath, databaseUrl, command = 'pg_dump', spawn: spawnImpl = spawn }) {
  const { connection, env } = target(databaseUrl);
  return run(command, ['--no-owner', '--no-privileges', '--clean', '--if-exists', '--format=plain', '--file', targetPath, connection], env, spawnImpl);
}

/**
 * Restore a plain SQL archive in one transaction; a failing statement rolls the whole restore back.
 * @param {{archivePath: string, databaseUrl: string, command?: string, spawn?: typeof spawn}} input
 * @returns {Promise<void>}
 */
export function psqlRestore({ archivePath, databaseUrl, command = 'psql', spawn: spawnImpl = spawn }) {
  const { connection, env } = target(databaseUrl);
  return run(command, ['--set', 'ON_ERROR_STOP=1', '--single-transaction', '--file', archivePath, connection], env, spawnImpl);
}
