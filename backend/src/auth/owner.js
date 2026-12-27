/**
 * Owner admin authentication (PO decision 2026-12-26, AUD-135).
 *
 * One local owner, one password, server-side sessions. The password is stored only as a scrypt hash with its own
 * parameters and salt; a session token exists only in the `HttpOnly` cookie, and the database holds its SHA-256 so a
 * database read cannot become a login. This is the **admin** identity; the learner participant cookie is separate.
 */

import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from '../errors.js';
import { sessionCookie } from './cookie.js';

const scrypt = promisify(scryptCallback);

/** OWASP's scrypt baseline: N=2^14, r=8, p=1. Stored with the hash so a later change verifies old rows. */
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });
/** A password short enough to guess is refused at the boundary; 12 is the documented floor. */
export const MIN_PASSWORD_LENGTH = 12;
/** Cookie name of the owner session. The participant cookie is a different name and a different table. */
export const OWNER_COOKIE = 'tryoutsim_owner';
/** Eight hours: one working day, short enough that a forgotten browser does not stay logged in forever. */
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * Hash a password for `owner_credential.passwordHash`.
 * @param {string} password
 * @returns {Promise<string>} `scrypt$N$r$p$salt$key`, both salt and key base64url
 */
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError('VALIDATION_FAILED', `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`, {
      fields: [{ path: 'password', message: `Use at least ${MIN_PASSWORD_LENGTH} characters.`, rule: 'min_length' }],
    });
  }
  const salt = randomBytes(16);
  const key = /** @type {Buffer} */ (await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }));
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/**
 * Verify a password against a stored hash in constant time.
 * @param {string} password
 * @param {string} stored
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltText, keyText] = parts;
  const salt = Buffer.from(saltText, 'base64url');
  const expected = Buffer.from(keyText, 'base64url');
  const key = /** @type {Buffer} */ (await scrypt(password, salt, expected.length, { N: Number(N), r: Number(r), p: Number(p) }));
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/**
 * The stored form of a session token. A token is random 256 bits; only its hash is durable.
 * @param {string} token
 * @returns {string}
 */
export function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Parse a `Cookie` request header into a plain object. Duplicate names keep the first value.
 * @param {string | undefined} header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (name === '' || name in out) continue;
    out[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

/**
 * A `Set-Cookie` value for the owner session.
 * @param {string} token empty string clears the cookie
 * @param {{secure?: boolean, maxAgeSeconds?: number}} [options]
 * @returns {string}
 */
export function ownerCookie(token, { secure = false, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000) } = {}) {
  return sessionCookie(OWNER_COOKIE, token, { secure, maxAgeSeconds });
}

/**
 * Build the owner auth service over Prisma.
 *
 * @param {object} deps
 * @param {any} deps.prisma
 * @param {() => number} [deps.now]
 * @param {number} [deps.maxAttempts] failed logins per window and client
 * @param {number} [deps.windowMs]
 * @returns {object}
 */
export function createOwnerAuth({ prisma, now = Date.now, maxAttempts = 5, windowMs = 15 * 60 * 1000 }) {
  /** @type {Map<string, {count: number, resetAt: number}>} */
  const failures = new Map();

  /**
   * Whether an owner password has been set. No credential means the setup route is the only way in.
   * @returns {Promise<boolean>}
   */
  async function hasPassword() {
    return (await prisma.ownerCredential.count()) > 0;
  }

  /**
   * Record one failed attempt for a client; refuse once the window's allowance is spent.
   * @param {string} client
   */
  function recordFailure(client) {
    const entry = failures.get(client);
    const at = now();
    if (entry === undefined || entry.resetAt <= at) {
      failures.set(client, { count: 1, resetAt: at + windowMs });
      return;
    }
    entry.count += 1;
  }

  /**
   * Refuse a client that spent its allowance. The key is the loopback peer, so the allowance is shared by every local
   * client (SEC-15): acceptable for a single-owner app, and safer than a key the client can reset.
   * @param {string} client
   */
  function assertNotLimited(client) {
    const entry = failures.get(client);
    if (entry === undefined) return;
    if (entry.resetAt <= now()) {
      failures.delete(client);
      return;
    }
    if (entry.count >= maxAttempts) {
      throw new AppError('RATE_LIMITED', 'Too many login attempts. Try again later.', {
        retryAfterMs: Math.max(0, entry.resetAt - now()),
      });
    }
  }

  /**
   * Store a fresh password and drop every existing session. Used for first-run setup and rotation.
   * @param {string} password
   * @returns {Promise<void>}
   */
  async function setPassword(password) {
    const at = new Date(now()).toISOString();
    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (/** @type {any} */ tx) => {
      await tx.ownerSession.deleteMany({});
      await tx.ownerCredential.upsert({
        where: { id: 'owner' },
        create: { id: 'owner', passwordHash, createdAt: at, updatedAt: at },
        update: { passwordHash, updatedAt: at },
      });
    });
  }

  /**
   * First-run setup: allowed only while no credential exists.
   * @param {string} password
   * @returns {Promise<{token: string, expiresAt: string}>}
   */
  async function setup(password) {
    if (await hasPassword()) {
      throw new AppError('CONFLICT', 'The owner password is already set.', { resource: 'owner', reason: 'already_configured' });
    }
    await setPassword(password);
    return issueSession();
  }

  /**
   * Verify the password and create a session.
   * @param {string} password
   * @param {string} client a rate-limit key (the loopback peer)
   * @returns {Promise<{token: string, expiresAt: string}>}
   */
  async function login(password, client) {
    assertNotLimited(client);
    const credential = await prisma.ownerCredential.findUnique({ where: { id: 'owner' } });
    // Verify even when no credential exists? No: nothing to compare, and setup is the documented first step.
    if (credential === null) {
      recordFailure(client);
      throw new AppError('UNAUTHENTICATED', 'The owner password is not configured.', { reason: 'not_configured' });
    }
    if (typeof password !== 'string' || !(await verifyPassword(password, credential.passwordHash))) {
      recordFailure(client);
      throw new AppError('UNAUTHENTICATED', 'The password is incorrect.', { reason: 'bad_credentials' });
    }
    failures.delete(client);
    return issueSession();
  }

  /**
   * Create a session row and return the token that belongs in the cookie.
   * @returns {Promise<{token: string, expiresAt: string}>}
   */
  async function issueSession() {
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + SESSION_TTL_MS).toISOString();
    await prisma.ownerSession.create({ data: { tokenHash: tokenHash(token), ownerId: 'owner', createdAt, expiresAt } });
    return { token, expiresAt };
  }

  /**
   * Resolve a cookie token to a live session, if any. An expired row is removed.
   * @param {string | null} token
   * @returns {Promise<boolean>}
   */
  async function authenticate(token) {
    if (typeof token !== 'string' || token.length === 0) return false;
    const row = await prisma.ownerSession.findUnique({ where: { tokenHash: tokenHash(token) } });
    if (row === null) return false;
    if (Date.parse(row.expiresAt) <= now()) {
      await prisma.ownerSession.deleteMany({ where: { tokenHash: row.tokenHash } });
      return false;
    }
    return true;
  }

  /**
   * Remove the session behind a token.
   * @param {string | null} token
   * @returns {Promise<void>}
   */
  async function logout(token) {
    if (typeof token !== 'string' || token.length === 0) return;
    await prisma.ownerSession.deleteMany({ where: { tokenHash: tokenHash(token) } });
  }

  /**
   * Rotate the password after proving the current one, then drop every session.
   * @param {string} currentPassword
   * @param {string} nextPassword
   * @returns {Promise<void>}
   */
  async function changePassword(currentPassword, nextPassword) {
    const credential = await prisma.ownerCredential.findUnique({ where: { id: 'owner' } });
    if (credential === null || !(await verifyPassword(currentPassword, credential.passwordHash))) {
      throw new AppError('UNAUTHENTICATED', 'The current password is incorrect.', { reason: 'bad_credentials' });
    }
    await setPassword(nextPassword);
  }

  return { hasPassword, setup, login, authenticate, logout, changePassword };
}
