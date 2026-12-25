/**
 * Graceful shutdown, separated from `main.js` so the drain order and the forced close are testable without a
 * database (DEPLOYMENT_AND_BACKUP §1.3): stop accepting, let in-flight requests finish, stop starting generation
 * jobs, then release Prisma, the pool and the single-instance lock.
 */

/** How long an in-flight request may finish before its socket is closed. */
export const DRAIN_TIMEOUT_MS = 10_000;

/**
 * Build the one shutdown handler for the process.
 *
 * @param {object} deps
 * @param {import('node:http').Server} deps.server
 * @param {{$disconnect: () => Promise<void>}} deps.prisma
 * @param {{end: () => Promise<void>}} deps.pool
 * @param {{stopScheduling: () => void}} deps.generation
 * @param {() => Promise<void>} deps.releaseLock
 * @param {number} [deps.drainTimeoutMs]
 * @param {(code: number) => void} [deps.exit]
 * @param {{info: Function}} [deps.logger]
 * @returns {(signal: string) => Promise<void>}
 */
export function createShutdown({
  server,
  prisma,
  pool,
  generation,
  releaseLock,
  drainTimeoutMs = DRAIN_TIMEOUT_MS,
  exit = (code) => process.exit(code),
  logger = console,
}) {
  let closing = false;

  return async function shutdown(signal) {
    if (closing) return;
    closing = true;
    logger.info(JSON.stringify({ level: 'info', event: 'shutdown', signal }));

    generation.stopScheduling();
    const drained = new Promise((resolve) => server.close(() => resolve(undefined)));
    server.closeIdleConnections();
    // A keep-alive or stalled request must not hold the process forever; `close` still reports once its socket dies.
    const forced = setTimeout(() => server.closeAllConnections(), drainTimeoutMs);
    await drained;
    clearTimeout(forced);

    await prisma.$disconnect();
    await pool.end();
    await releaseLock();
    exit(0);
  };
}
