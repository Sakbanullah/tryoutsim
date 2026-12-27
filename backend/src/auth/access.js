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
 * Strip trailing slashes so `/bootstrap/` and `/bootstrap` are one path. A caller that compares paths as strings
 * (the participant-free set) must normalise first, or the extra slash silently takes the expensive branch (INFO-03).
 * @param {string} path
 * @returns {string}
 */
export function normalisePath(path) {
  return path.replace(/\/+$/, '') || '/';
}

/**
 * Whether a request needs the owner session. `path` is the API path without `/api/v1`.
 * @param {string} method
 * @param {string} path
 * @returns {boolean}
 */
export function isAdminPath(method, path) {
  const clean = normalisePath(path);
  if (PUBLIC_AUTH_PATHS.includes(clean)) return false;
  if (clean === '/auth/password') return true;
  if (clean.startsWith('/auth/')) return true;
  // Starting a session is a learner action that happens to live under /packages (FRONTEND_API_MAPPING E12, class L):
  // the handler binds the caller's participant, so it must run after participant resolution, not as the owner.
  if (method.toUpperCase() === 'POST' && /^\/packages\/[^/]+\/sessions$/.test(clean)) return false;
  // Materials are owner-only, reads included (SEC-09): a draft body and its version history are not learner content,
  // and the learner reaches approved material through `GET /recommendations/materials` (class L).
  if (clean === '/packages' || clean.startsWith('/packages/')) return method.toUpperCase() === 'GET' ? false : true;
  if (LEARNER_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`))) return false;
  return true;
}
