/**
 * Serve the built frontend from the API origin (AUD-20, DEPLOYMENT_AND_BACKUP §2). One origin means the
 * browser's `/api/v1` calls are same-site, so no CORS grant is needed and the loopback-only, CSRF-header
 * and `Host` rules keep guarding every request — they run before this handler is reached.
 *
 * Only `GET`/`HEAD` reach here; anything that escapes the root, or a missing file with an extension, is a
 * miss so the caller can answer `404` in the API envelope. A route without an extension falls back to
 * `index.html`, which is how a client-side route survives a reload.
 */

import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

/** The asset types a Vite build emits. Anything else is served as an opaque download. */
const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
});

/**
 * The document's own policy: the app loads its bundle and styles from this origin and calls its own API.
 * It is deliberately not the API's `default-src 'none'`, which exists to make an API answer inert.
 */
const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * Resolve a request path to a file inside `root`, or `null` when it would escape.
 * @param {string} root absolute directory
 * @param {string} pathname decoded request path
 * @returns {string | null}
 */
function fileFor(root, pathname) {
  const relative = pathname.replace(/^\/+/, '');
  const target = resolve(root, relative === '' ? 'index.html' : relative);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

/**
 * Build the static handler.
 * @param {{root: string, logger?: {warn: Function}}} options
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, pathname: string) => Promise<boolean>}
 *   resolves `true` when the response was written, `false` for a miss (the caller answers 404)
 */
export function createStaticHandler({ root, logger = console }) {
  const base = resolve(root);

  /** @param {import('node:http').ServerResponse} res @param {string} file @param {number} status */
  const write = async (res, file, status) => {
    const body = await readFile(file);
    res.writeHead(status, {
      'content-type': TYPES[/** @type {keyof typeof TYPES} */ (extname(file).toLowerCase())] ?? 'application/octet-stream',
      'content-length': body.length,
      // Vite fingerprints asset names, so they may be cached; the document may not, or a reload pins an old build.
      'cache-control': extname(file) === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': UI_CSP,
    });
    res.end(body);
  };

  return async (req, res, pathname) => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return false;

    const file = fileFor(base, pathname);
    if (file === null) {
      logger.warn({ event: 'static_traversal_blocked', pathname });
      return false;
    }

    try {
      const stats = await stat(file);
      if (stats.isFile()) {
        await write(res, file, 200);
        return true;
      }
    } catch {
      // Fall through to the document: a client-side route has no file of its own.
    }

    // A missing asset is a real 404; a missing page is the app's route, so it gets the document.
    if (extname(file) !== '') return false;
    try {
      await write(res, join(base, 'index.html'), 200);
      return true;
    } catch {
      return false;
    }
  };
}
