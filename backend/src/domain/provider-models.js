/**
 * Provider presets, capability records and `listModels` parsing
 * (AI_PROVIDER_ARCHITECTURE §3, §5, §6).
 *
 * A preset only prefills `baseUrl` and the keyless shape. It is never a claim
 * about capability: a model with nothing detected and nothing set reads
 * conservatively — no JSON mode, no streaming, unknown context (§6).
 */

/** The closed preset set (DATABASE_SCHEMA C-16). */
export const PRESETS = Object.freeze({
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', requiresKey: true },
  openai_compatible: { baseUrl: null, requiresKey: false },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', requiresKey: false },
  custom: { baseUrl: null, requiresKey: false },
});

/** Default request timeout; overridable per provider (`timeoutMs`, DATABASE_SCHEMA B-16). */
export const DEFAULT_TIMEOUT_MS = 60000;

/**
 * The conservative capability record of a model nobody has probed or corrected.
 *
 * Wire shape is the frontend contract (`ModelCapabilities` in
 * FRONTEND_DATA_CONTRACTS.md): each field carries its `source`.
 * @returns {{jsonMode: {value: boolean, source: 'detected'|'manual'}, streaming: {value: boolean, source: 'detected'|'manual'}, maxContext: {value: number|null, source: 'detected'|'manual'}}}
 */
export function conservativeCapabilities() {
  return {
    jsonMode: { value: false, source: 'detected' },
    streaming: { value: false, source: 'detected' },
    maxContext: { value: null, source: 'detected' },
  };
}

/**
 * The preset's default `baseUrl`.
 * @param {string} preset
 * @returns {string | null}
 */
export function presetBaseUrl(preset) {
  return PRESETS[preset]?.baseUrl ?? null;
}

/**
 * Whether the preset needs a key. A stored secret always wins over the preset:
 * the user may have entered one for a `custom` gateway.
 * @param {string} preset
 * @returns {boolean}
 */
export function presetRequiresKey(preset) {
  return PRESETS[preset]?.requiresKey ?? false;
}

/** Cloud metadata endpoints and link-local literals a user-supplied base URL must never reach (SSRF, SECURITY §2). */
const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata', 'instance-data']);

/**
 * A host as a comparison key: lower case, no brackets, no trailing dot. `localhost.` and `[::1]` are the same host as
 * `localhost` and `::1`, and a trailing dot is a DNS absolute name, not a different host (SEC-04).
 * @param {string} hostname
 * @returns {string}
 */
export function normaliseHost(hostname) {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
}

/**
 * Expand an IPv6 literal to its sixteen bytes, or `null` when the text is not IPv6. Handles `::` compression and an
 * embedded IPv4 tail (`::ffff:169.254.169.254`).
 * @param {string} host without brackets
 * @returns {Uint8Array | null}
 */
function ipv6Bytes(host) {
  if (!host.includes(':')) return null;
  const [head, tail, extra] = host.split('::');
  if (extra !== undefined) return null;
  const parseGroup = (part) => {
    if (part === '') return [];
    const groups = part.split(':');
    /** @type {number[]} */
    const out = [];
    for (const [index, group] of groups.entries()) {
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(group)) {
        if (index !== groups.length - 1) return null;
        const octets = group.split('.').map(Number);
        if (octets.some((octet) => octet > 255)) return null;
        out.push(octets[0], octets[1], octets[2], octets[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      const value = Number.parseInt(group, 16);
      out.push(value >> 8, value & 0xff);
    }
    return out;
  };
  const headBytes = parseGroup(head ?? '');
  const tailBytes = parseGroup(tail ?? '');
  if (headBytes === null || tailBytes === null) return null;
  const missing = 16 - headBytes.length - tailBytes.length;
  if (tail === undefined ? missing !== 0 : missing < 0) return null;
  return new Uint8Array([...headBytes, ...new Array(Math.max(missing, 0)).fill(0), ...tailBytes]);
}

/** IPv4 ranges a provider address may never be: unspecified and the link-local block that hosts cloud metadata. */
function blockedIpv4(a, b, c, d) {
  return (a === 0 && b === 0 && c === 0 && d === 0) || (a === 169 && b === 254);
}

/**
 * Whether an IPv4 or IPv6 literal points at an unspecified or link-local address, including the IPv4 mapped, NAT64
 * and 6to4 shapes that carry an IPv4 address inside an IPv6 literal (SEC-04).
 * @param {string} host
 * @returns {boolean}
 */
export function isBlockedAddress(host) {
  const clean = normaliseHost(host);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) {
    const octets = clean.split('.').map(Number);
    return octets.every((octet) => octet <= 255) && blockedIpv4(octets[0], octets[1], octets[2], octets[3]);
  }
  const bytes = ipv6Bytes(clean);
  if (bytes === null) return false;
  if (bytes.every((byte) => byte === 0)) return true;
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return blockedIpv4(bytes[12], bytes[13], bytes[14], bytes[15]);
  }
  const nat64 = bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0);
  if (nat64) return blockedIpv4(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return blockedIpv4(bytes[2], bytes[3], bytes[4], bytes[5]);
  return bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80;
}

/**
 * Whether a host is a metadata endpoint or a link-local literal. Loopback and LAN model servers stay allowed;
 * this blocks the classic SSRF targets without breaking Ollama/LM Studio (AUD-124).
 * @param {string} hostname URL hostname, IPv6 brackets included
 * @returns {boolean}
 */
export function isMetadataHost(hostname) {
  const host = normaliseHost(hostname);
  return METADATA_HOSTS.has(host) || isBlockedAddress(host);
}

/**
 * Normalise a base URL: http(s) only, no credentials, no trailing slash, no
 * trailing `/chat/completions` (the transport appends the route).
 *
 * @param {unknown} value
 * @param {import('../http/validation.js').FieldErrors} errors
 * @param {string} path
 * @returns {string | undefined}
 */
export function checkBaseUrl(value, errors, path) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.add(path, 'A base URL is required for this preset.', 'required');
    return undefined;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    errors.add(path, 'The base URL must be an absolute http(s) URL.', 'url');
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    errors.add(path, 'The base URL must use http or https.', 'scheme');
    return undefined;
  }
  if (url.username || url.password) {
    errors.add(path, 'The base URL must not contain credentials.', 'no_credentials');
    return undefined;
  }
  if (isMetadataHost(url.hostname)) {
    errors.add(path, 'The base URL must not point at a metadata or link-local address.', 'private_address');
    return undefined;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}`;
}

/**
 * A credential is named by shape, not by a fixed list: a gateway may call its header `x-litellm-api-key` or
 * `cf-aig-authorization`, and a literal list let those reach `headersJson` (SEC-05). The word boundary keeps
 * ordinary names such as `max-tokens` out.
 */
const CREDENTIAL_NAME = /(?:^|[^a-z])(auth|key|token|secret|cookie|session)/;

/**
 * Whether a header carries a credential. Such a header is built from the stored key at send time; storing or
 * returning it would put the key in the database, a backup or a response (SECRETS §3, SEC-3).
 * @param {string} name
 * @returns {boolean}
 */
export function isCredentialHeader(name) {
  return CREDENTIAL_NAME.test(name.toLowerCase());
}

/**
 * Body parameters that carry a credential. Narrower than a header name on purpose: `max_tokens` is a legitimate
 * chat option, so only the credential-shaped ones are refused and dropped from a stored row (SEC-05).
 * @param {string} name
 * @returns {boolean}
 */
export function isCredentialParam(name) {
  return /(?:^|[^a-z])(authorization|api[-_]?key|access[-_]?token|auth[-_]?token|secret|cookie|session)/.test(
    name.toLowerCase(),
  );
}

/**
 * Reject a stored header that would carry credentials: every credential header is materialised from the secret
 * at send time, never stored (SECRETS §3, SEC-3).
 *
 * @param {unknown} headers
 * @param {import('../http/validation.js').FieldErrors} errors
 * @returns {Record<string, string> | undefined}
 */
export function checkHeaders(headers, errors) {
  if (headers === undefined) return {};
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) {
    errors.add('headers', 'headers must be an object of strings.', 'type');
    return undefined;
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, value] of Object.entries(/** @type {Record<string, unknown>} */ (headers))) {
    if (isCredentialHeader(name)) {
      errors.add(`headers.${name}`, 'A credential header is built from the stored key and cannot be stored.', 'credential_header');
    } else if (typeof value !== 'string') {
      errors.add(`headers.${name}`, 'Header values must be strings.', 'type');
    } else {
      out[name] = value;
    }
  }
  return out;
}

/**
 * Parse an OpenAI-compatible `/models` body into model ids. The list is a
 * convenience: it never decides whether a typed model id is allowed (§5).
 * @param {unknown} body
 * @returns {string[] | null} ids, or `null` when the body is not a model list
 */
export function parseModelList(body) {
  const data = /** @type {{data?: unknown}} */ (body)?.data;
  if (!Array.isArray(data)) return null;
  const ids = data
    .map((entry) => /** @type {{id?: unknown}} */ (entry)?.id)
    .filter((id) => typeof id === 'string' && id.length > 0);
  return /** @type {string[]} */ (ids);
}

/**
 * Merge auto-detected capabilities with the stored record. A field whose stored
 * `source` is `manual` is never overwritten by a later detection (§6).
 *
 * @param {ReturnType<typeof conservativeCapabilities>} stored
 * @param {{jsonMode: boolean, streaming: boolean, maxContext: number | null}} detected
 * @returns {ReturnType<typeof conservativeCapabilities>}
 */
export function mergeDetected(stored, detected) {
  /** @param {'jsonMode'|'streaming'|'maxContext'} field */
  const pick = (field) => (stored?.[field]?.source === 'manual' ? stored[field] : { value: detected[field], source: 'detected' });
  return {
    jsonMode: /** @type {{value: boolean, source: 'detected'}} */ (pick('jsonMode')),
    streaming: /** @type {{value: boolean, source: 'detected'}} */ (pick('streaming')),
    maxContext: /** @type {{value: number|null, source: 'detected'}} */ (pick('maxContext')),
  };
}

/**
 * Validate the body of `PUT /providers/:id/capabilities`. Every field is
 * editable and a manual edit sets `source: 'manual'` (§6). A field the body does
 * not mention keeps its stored value.
 *
 * @param {Record<string, unknown>} body
 * @param {import('../http/validation.js').FieldErrors} errors
 * @returns {Partial<ReturnType<typeof conservativeCapabilities>>}
 */
export function parseCapabilities(body, errors) {
  /** @type {Partial<ReturnType<typeof conservativeCapabilities>>} */
  const out = {};
  const known = new Set(['jsonMode', 'streaming', 'maxContext']);
  for (const key of Object.keys(body)) {
    if (!known.has(key)) errors.add(key, `${key} is not a capability field.`, 'unknown_field');
  }
  for (const field of ['jsonMode', 'streaming']) {
    const entry = body[field];
    if (entry === undefined) continue;
    const value = /** @type {{value?: unknown}} */ (entry)?.value;
    if (typeof value !== 'boolean') {
      errors.add(`${field}.value`, `${field} must be a boolean.`, 'type');
      continue;
    }
    out[/** @type {'jsonMode'|'streaming'} */ (field)] = { value, source: 'manual' };
  }
  if (body.maxContext !== undefined) {
    const value = /** @type {{value?: unknown}} */ (body.maxContext)?.value;
    if (value !== null && !(Number.isSafeInteger(value) && /** @type {number} */ (value) > 0)) {
      errors.add('maxContext.value', 'maxContext must be a positive integer or null.', 'int_range');
    } else {
      out.maxContext = { value: /** @type {number|null} */ (value), source: 'manual' };
    }
  }
  if (!errors.any && Object.keys(out).length === 0) {
    errors.add('', 'At least one capability field is required.', 'required');
  }
  return out;
}
