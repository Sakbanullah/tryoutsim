/**
 * Shutdown order (DEPLOYMENT_AND_BACKUP §1.3, AUD-117): stop accepting, drain in-flight requests, stop scheduling
 * generation jobs, then release Prisma, the pool and the lock. A stalled request is force-closed at the timeout, and
 * a second signal joins the first shutdown instead of racing it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShutdown } from '../src/shutdown.js';

/** A server double that closes only when `closeAllConnections` is called, unless `drainImmediately` is set. */
function fakeServer({ drainImmediately = true } = {}) {
  const calls = [];
  let closed = null;
  let closeAll = false;
  const server = {
    close(callback) {
      calls.push('close');
      closed = callback;
      if (drainImmediately) callback();
      return server;
    },
    closeIdleConnections() {
      calls.push('closeIdleConnections');
    },
    closeAllConnections() {
      calls.push('closeAllConnections');
      closeAll = true;
      if (closed !== null) closed();
    },
  };
  return { server, calls, hasClosed: () => closeAll };
}

/** A shutdown fixture with spies, recording the order of side effects. */
function fixture({ drainImmediately = true, drainTimeoutMs = 50 } = {}) {
  const order = [];
  const { server, calls } = fakeServer({ drainImmediately });
  const shutdown = createShutdown({
    server,
    prisma: { $disconnect: async () => { order.push('disconnect'); } },
    pool: { end: async () => { order.push('pool.end'); } },
    generation: { stopScheduling: () => { order.push('stopScheduling'); } },
    releaseLock: async () => { order.push('releaseLock'); },
    drainTimeoutMs,
    exit: (code) => { order.push(`exit:${code}`); },
    logger: { info: () => {} },
  });
  return { shutdown, order, calls };
}

test('shutdown drains requests before releasing the pool and the lock', async () => {
  const { shutdown, order, calls } = fixture();
  await shutdown('SIGTERM');
  assert.deepEqual(calls, ['close', 'closeIdleConnections']);
  assert.deepEqual(order, ['stopScheduling', 'disconnect', 'pool.end', 'releaseLock', 'exit:0']);
});

test('a stalled request is force-closed at the drain timeout', async () => {
  const { shutdown, order, calls } = fixture({ drainImmediately: false });
  await shutdown('SIGTERM');
  assert.ok(calls.includes('closeAllConnections'), 'the timeout closes the socket');
  assert.deepEqual(order, ['stopScheduling', 'disconnect', 'pool.end', 'releaseLock', 'exit:0']);
});

test('a second signal joins the running shutdown', async () => {
  const { shutdown, order, calls } = fixture();
  await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
  assert.equal(calls.filter((call) => call === 'close').length, 1);
  assert.deepEqual(order, ['stopScheduling', 'disconnect', 'pool.end', 'releaseLock', 'exit:0']);
});
