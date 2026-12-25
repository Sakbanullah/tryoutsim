/**
 * One `Set-Cookie` value. Both identities (owner and participant) share the attribute set that matters for a local
 * first-party app: `HttpOnly` so script cannot read it, `SameSite=Lax` so a cross-site form cannot drive a write, and
 * `Secure` only when the deployment is behind TLS.
 *
 * @param {string} name
 * @param {string} token empty clears the cookie
 * @param {{secure?: boolean, maxAgeSeconds?: number}} [options]
 * @returns {string}
 */
export function sessionCookie(name, token, { secure = false, maxAgeSeconds = 0 } = {}) {
  const value = token === '' ? '' : encodeURIComponent(token);
  const age = token === '' ? 0 : maxAgeSeconds;
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;
}
