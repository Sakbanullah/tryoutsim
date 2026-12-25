/**
 * Owner auth routes (PO decision 2026-12-26, AUD-135). The cookie is the only credential the client holds; the
 * password and the session token never appear in a response body.
 */

import { OWNER_COOKIE, ownerCookie, parseCookies } from '../auth/owner.js';

/** The token from a request's cookie header, or `''`. */
function ownerToken(req) {
  return parseCookies(req?.headers?.cookie)[OWNER_COOKIE] ?? '';
}

/**
 * Register setup/login/logout/status/password. The admin policy guards `/auth/password`; the other four are public.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{auth: any, secureCookie?: boolean}} deps
 */
export function registerAuthRoutes(router, { auth, secureCookie = false }) {
  /** @param {string} token */
  const cookie = (token) => ({ 'set-cookie': ownerCookie(token, { secure: secureCookie }) });

  router.add('POST', '/auth/setup', async ({ body }) => {
    const session = await auth.setup(/** @type {{password?: string}} */ (body)?.password);
    return { data: { authenticated: true, expiresAt: session.expiresAt }, headers: cookie(session.token) };
  });

  router.add('POST', '/auth/login', async ({ body, req }) => {
    const client = /** @type {{socket?: {remoteAddress?: string}}} */ (req)?.socket?.remoteAddress ?? 'local';
    const session = await auth.login(/** @type {{password?: string}} */ (body)?.password, client);
    return { data: { authenticated: true, expiresAt: session.expiresAt }, headers: cookie(session.token) };
  });

  router.add('POST', '/auth/logout', async ({ req }) => {
    await auth.logout(ownerToken(req));
    return { data: { authenticated: false }, headers: cookie('') };
  });

  router.add('GET', '/auth/status', async ({ req }) => ({
    data: { configured: await auth.hasPassword(), authenticated: await auth.authenticate(ownerToken(req)) },
  }));

  router.add('POST', '/auth/password', async ({ body, req }) => {
    const input = /** @type {{currentPassword?: string, newPassword?: string}} */ (body);
    // The policy already proved the cookie; the current password proves it again for this destructive change.
    await auth.changePassword(input?.currentPassword, input?.newPassword);
    await auth.logout(ownerToken(req));
    return { data: { authenticated: false }, headers: cookie('') };
  });
}
