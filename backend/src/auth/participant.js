/**
 * Participant identity (PO decision 2026-12-26, AUD-136).
 *
 * A learner never signs in. The server issues an opaque `HttpOnly` cookie; the database stores its SHA-256 and a
 * participant id, and every session row belongs to one participant. The cookie is an identifier, not a credential: it
 * grants nothing beyond that learner's own history.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { sessionCookie } from './cookie.js';
import { parseCookies, tokenHash } from './owner.js';

/** Distinct from the owner cookie on purpose: one must never be accepted as the other. */
export const PARTICIPANT_COOKIE = 'tryoutsim_participant';
/** A learner keeps the same cookie for a year; there is no password to re-authenticate with. */
export const PARTICIPANT_TTL_SECONDS = 365 * 24 * 60 * 60;
/** Touch `lastSeenAt` at most hourly, so an ordinary request is a read, not a write. */
const TOUCH_MS = 60 * 60 * 1000;

/**
 * Build the participant service.
 * @param {object} deps
 * @param {any} deps.prisma
 * @param {() => number} [deps.now]
 * @param {boolean} [deps.secure]
 * @returns {{resolve: (cookieHeader: string | undefined, options?: {beforeIssue?: () => void}) => Promise<{participantId: string, setCookie: string | null}>}}
 */
export function createParticipantStore({ prisma, now = Date.now, secure = false }) {
  /**
   * Resolve a request's cookie to a participant, issuing one when there is none, on an unknown token, or on an
   * expired/missing row.
   * @param {string | undefined} cookieHeader
   * @param {{beforeIssue?: () => void}} [options] called only when a row would be created, so the caller can refuse
   *   the mint before it happens (SEC-07: a rotated cookie must not create a row per request)
   * @returns {Promise<{participantId: string, setCookie: string | null}>}
   */
  async function resolve(cookieHeader, { beforeIssue } = {}) {
    const token = parseCookies(cookieHeader)[PARTICIPANT_COOKIE] ?? '';
    if (token !== '') {
      const row = await prisma.participant.findUnique({ where: { tokenHash: tokenHash(token) } });
      if (row !== null) {
        if (now() - Date.parse(row.lastSeenAt) >= TOUCH_MS) {
          await prisma.participant.update({ where: { id: row.id }, data: { lastSeenAt: new Date(now()).toISOString() } });
        }
        return { participantId: row.id, setCookie: null };
      }
    }
    return issue(beforeIssue);
  }

  /** Create a participant row and the cookie that identifies it. */
  async function issue(beforeIssue) {
    beforeIssue?.();
    const token = randomBytes(32).toString('base64url');
    const at = new Date(now()).toISOString();
    const id = `prt_${randomUUID()}`;
    await prisma.participant.create({ data: { id, tokenHash: tokenHash(token), createdAt: at, lastSeenAt: at } });
    return {
      participantId: id,
      setCookie: sessionCookie(PARTICIPANT_COOKIE, token, { secure, maxAgeSeconds: PARTICIPANT_TTL_SECONDS }),
    };
  }

  return { resolve };
}
