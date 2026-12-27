/**
 * The admin boundary (PO decision 2026-12-26, AUD-135). The learner surface is public; every management route is
 * owner-only. New routes default to admin: only the prefixes listed here are reachable without a session, so a module
 * added later cannot accidentally widen the public surface.
 */

/** Learner-facing prefixes. Everything else is admin. */
const LEARNER_PREFIXES = Object.freeze([
  '/health',
  '/bootstrap',
  '/competencies',
  '/latihan',
  '/analytics',
  '/recommendations',
  '/sessions',
  '/notifications',
]);

/** Auth routes an unauthenticated client must reach: setup, login, logout, status. */
const PUBLIC_AUTH_PATHS = Object.freeze(['/auth/setup', '/auth/login', '/auth/logout', '/auth/status']);

/**
 * Whether a request needs the owner session. `path` is the API path without `/api/v1`.
 * @param {string} method
 * @param {string} path
 * @returns {boolean}
 */
export function isAdminPath(method, path) {
  const clean = path.replace(/\/+$/, '') || '/';
  if (PUBLIC_AUTH_PATHS.includes(clean)) return false;
  if (clean === '/auth/password') return true;
  if (clean.startsWith('/auth/')) return true;
  // Starting a session is a learner action that happens to live under /packages (FRONTEND_API_MAPPING E12, class L):
  // the handler binds the caller's participant, so it must run after participant resolution, not as the owner.
  if (method.toUpperCase() === 'POST' && /^\/packages\/[^/]+\/sessions$/.test(clean)) return false;
  if (clean === '/materials' || clean.startsWith('/materials/')) return method.toUpperCase() === 'GET' ? false : true;
  if (clean === '/packages' || clean.startsWith('/packages/')) return method.toUpperCase() === 'GET' ? false : true;
  if (LEARNER_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`))) return false;
  return true;
}
