/**
 * PostgreSQL client binaries (DEPLOYMENT_AND_BACKUP §2–§3): `pg_dump` for the archive and `psql` for
 * the restore. The connection string is passed as the last argument and never logged; the reason a
 * failed run records comes from stderr; the connection string itself is never logged.
 */

import { spawn } from 'node:child_process';

/** A connection URL from an environment value: a stray CR/LF from a Windows batch file would corrupt the db name. */
function connectionString(value) {
  return String(value).replace(/[\r\n]/g, '').trim();
}

/**
 * Run a client binary and resolve when it exits 0, rejecting with its stderr otherwise.
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<void>}
 */
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
 * Write a plain SQL dump to `targetPath`. `--no-owner`/`--no-privileges` keep the archive machine
 * independent (the roles of another machine are not restored); `--clean --if-exists` makes the archive
 * replace the current objects instead of colliding with them; the format is plain because the restore
 * is a single `psql --single-transaction`.
 * @param {{targetPath: string, databaseUrl: string, command?: string}} input
 * @returns {Promise<void>}
 */
export function pgDumpTo({ targetPath, databaseUrl, command = 'pg_dump' }) {
  return run(command, ['--no-owner', '--no-privileges', '--clean', '--if-exists', '--format=plain', '--file', targetPath, connectionString(databaseUrl)]);
}

/**
 * Restore a plain SQL archive in one transaction; a failing statement rolls the whole restore back.
 * @param {{archivePath: string, databaseUrl: string, command?: string}} input
 * @returns {Promise<void>}
 */
export function psqlRestore({ archivePath, databaseUrl, command = 'psql' }) {
  return run(command, ['--set', 'ON_ERROR_STOP=1', '--single-transaction', '--file', archivePath, connectionString(databaseUrl)]);
}
