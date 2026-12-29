/**
 * The `node:http` server: reads the body, dispatches through the router, and
 * writes exactly one envelope per response.
 *
 * Rules held here so no handler has to remember them:
 * - the base path is `/api/v1` and the process binds loopback only (SECURITY §2);
 * - a request whose `Host` is not the loopback origin is refused with `421`
 *   before any handler sees it, and a state-changing request must carry
 *   `x-tryoutsim-client: 1` (SECURITY §2, DNS rebinding / CSRF);
 * - a bodied request must be `application/json`, so a cross-site "simple"
 *   request cannot write with `text/plain` (SECURITY §2);
 * - a JSON body is parsed once, with a size cap, and a malformed body is a
 *   `VALIDATION_FAILED`, never a crash;
 * - an unexpected exception becomes a `500` with a request id and no internal
 *   detail — the stack goes to the log, never to the client (ERROR_HANDLING §2).
 */

import { createServer } from 'node:http';
import { AppError, UnhandledError } from '../errors.js';
import { failure, success } from './envelope.js';
import { newRequestId } from './request-id.js';

/** Largest accepted request body. Session saves are small; uploads are not an API here. */
const MAX_BODY_BYTES = 1024 * 1024;

/** The only hostnames the API answers to; anything else is a rebound domain (SECURITY §2, SEC-1). */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);

/** Methods that cannot change state, so the client header is not required for them. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Response headers on every API answer: no sniffing, no framing, no subresources (AUD-127). */
const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
});

/**
 * Refuse a request whose `Host` is not the loopback origin. A hostile page can make its own
 * domain resolve to `127.0.0.1:4317`; the browser then sends that domain as `Host`, which this
 * check rejects with `421` before routing (SECURITY §2).
 * @param {import('node:http').IncomingMessage} req
 */
function assertLoopbackHost(req) {
  const raw = req.headers.host;
  const match = typeof raw === 'string' ? /^([a-z0-9.-]+)(?::(\d+))?$/i.exec(raw) : null;
  if (match === null || !LOOPBACK_HOSTNAMES.has(match[1].toLowerCase())) {
    throw new AppError('MISDIRECTED_REQUEST', 'Request host is not the loopback origin.');
  }
  const port = match[2] === undefined ? null : Number(match[2]);
  if (port !== null && port !== /** @type {import('node:net').Socket} */ (req.socket).localPort) {
    throw new AppError('MISDIRECTED_REQUEST', 'Request host is not the loopback origin.');
  }
}

/**
 * Require the client header on every state-changing request. A cross-origin `fetch` cannot add
 * it without a CORS preflight, which this server never grants (SECURITY §2).
 * @param {import('node:http').IncomingMessage} req
 * @param {string} method
 */
function assertClientHeader(req, method) {
  if (SAFE_METHODS.has(method) || req.headers['x-tryoutsim-client'] === '1') return;
  throw new AppError('VALIDATION_FAILED', 'The client header is required.', {
    fields: [{ path: 'x-tryoutsim-client', message: 'Send x-tryoutsim-client: 1.', rule: 'client_header' }],
  });
}

/**
 * Whether the request carries bytes. `content-length` is authoritative; a chunked body has none.
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
function hasBody(req) {
  const length = Number.parseInt(String(req.headers['content-length'] ?? ''), 10);
  return (Number.isFinite(length) && length > 0) || req.headers['transfer-encoding'] !== undefined;
}

/**
 * Refuse a bodied request whose media type is not `application/json`. Without this, a cross-origin
 * `fetch` with `text/plain` is a CORS "simple request" and its JSON body is still parsed (SECURITY §2).
 * A body-less request (pause, delete) is accepted: there is nothing to parse.
 * @param {import('node:http').IncomingMessage} req
 * @param {string} method
 */
function assertJsonContentType(req, method) {
  if (SAFE_METHODS.has(method) || !hasBody(req)) return;
  const raw = req.headers['content-type'];
  const type = typeof raw === 'string' ? raw.split(';', 1)[0].trim().toLowerCase() : '';
  if (type === 'application/json') return;
  throw new AppError('VALIDATION_FAILED', 'Request body must be JSON.', {
    fields: [{ path: 'content-type', message: 'Send application/json.', rule: 'content_type' }],
  });
}

/**
 * Read and parse a JSON request body.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>} parsed body, or `undefined` when empty
 */
function readJson(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new AppError('VALIDATION_FAILED', 'Request body is too large.', {
          fields: [{ path: '', message: 'Body exceeds 1 MiB.', rule: 'max_bytes' }],
        }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new AppError('VALIDATION_FAILED', 'Request body is not valid JSON.', {
          fields: [{ path: '', message: 'Body must be valid JSON.', rule: 'json' }],
        }));
      }
    });

    req.on('error', reject);
  });
}

/**
 * Write one response.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(text);
}

/**
 * Build the HTTP server.
 *
 * @param {object} options
 * @param {ReturnType<import('./router.js').createRouter>} options.router
 * @param {{info: Function, error: Function}} [options.logger]
 * @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, method: string, path: string) => Promise<boolean>} [options.authorize]
 *   the auth boundary; it may set response headers (the participant cookie) before the handler runs. Omitted only by
 *   tests that exercise a router in isolation
 * @param {() => void} [options.onMutation]
 *   called after a non-GET handler succeeds, so a read cache never serves a snapshot older than a write. Omitted by
 *   tests that do not cache
 * @param {((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, pathname: string) => Promise<boolean>) | null} [options.serveStatic]
 *   serves the built frontend on this origin (AUD-20); `null` keeps the process API-only. Loopback and `Host` checks
 *   still run first, so a page cannot be loaded from a rebound domain
 * @returns {import('node:http').Server}
 */
export function createHttpServer({ router, logger = console, authorize = async () => true, onMutation, serveStatic = null }) {
  return createServer(async (req, res) => {
    const requestId = newRequestId();
    const startedAt = Date.now();

    try {
      assertLoopbackHost(req);
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (!url.pathname.startsWith('/api/v1/')) {
        // The built UI shares this origin, so its `/api/v1` calls are same-site and no CORS grant exists (AUD-20).
        if (serveStatic !== null && (await serveStatic(req, res, url.pathname))) {
          logger.info({ event: 'request', method, path: url.pathname, status: res.statusCode, ms: Date.now() - startedAt });
          return;
        }
        throw new AppError('NOT_FOUND', 'No such route.', { resource: 'route', id: url.pathname });
      }

      const match = router.match(method, url.pathname.slice('/api/v1'.length));
      if (match === null) {
        throw new AppError('NOT_FOUND', 'No such route.', { resource: 'route', id: url.pathname });
      }
      if (!(await authorize(req, res, method, url.pathname.slice('/api/v1'.length)))) {
        throw new AppError('UNAUTHENTICATED', 'Sign in as the owner to use this route.');
      }
      if ('allowed' in match) {
        res.setHeader('allow', match.allowed.join(', '));
        throw new AppError('CONFLICT', 'Method not allowed for this route.', {
          resource: 'route',
          reason: 'method_not_allowed',
        });
      }

      assertClientHeader(req, method);
      assertJsonContentType(req, method);
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readJson(req);
      const { status = 200, data, headers } = await match.handler({ params: match.params, body, query: url.searchParams, req });
      // A successful write invalidates read caches; a refused write (4xx/5xx) leaves them alone.
      if (!SAFE_METHODS.has(method) && onMutation !== undefined) onMutation();
      if (headers !== undefined && headers !== null) {
        for (const [name, value] of Object.entries(headers)) res.setHeader(name, String(value));
      }
      if (status === 204) {
        res.writeHead(204, { 'cache-control': 'no-store', ...SECURITY_HEADERS });
        res.end();
      } else {
        send(res, status, success(data));
      }
    } catch (error) {
      if (error instanceof AppError) {
        send(res, error.status, failure(error, requestId));
      } else {
        logger.error(JSON.stringify({
          level: 'error', event: 'unhandled', requestId, message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        }));
        const unhandled = new UnhandledError(requestId, error);
        send(res, unhandled.status, failure(unhandled, requestId));
      }
    } finally {
      logger.info(JSON.stringify({
        level: 'info', event: 'request', requestId, method: req.method,
        path: req.url, status: res.statusCode, durationMs: Date.now() - startedAt,
      }));
    }
  });
}
