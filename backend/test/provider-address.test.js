/**
 * A provider URL may not reach a link-local or metadata address, whatever shape it takes (SEC-04): the mapped, NAT64
 * and 6to4 IPv6 forms carry an IPv4 address, and a name is only as innocent as its DNS answer.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProviderClient } from '../src/domain/provider-client.js';
import { isBlockedAddress, isMetadataHost } from '../src/domain/provider-models.js';
import { ProviderFailure } from '../src/domain/provider-errors.js';

const KEY = 'sk-test-0123456789abcdefWXYZ';

test('every literal shape of a link-local address is recognised', () => {
  for (const host of [
    '169.254.169.254',
    '0.0.0.0',
    '[::ffff:169.254.169.254]',
    '[64:ff9b::169.254.169.254]',
    '[2002:a9fe:a9fe::]',
    '[fe80::1]',
    '[::]',
  ]) {
    assert.equal(isMetadataHost(host), true, host);
  }
  for (const host of ['127.0.0.1', '[::1]', '192.168.1.20', '[fd00::1]', 'example.test']) {
    assert.equal(isMetadataHost(host), false, host);
  }
  assert.equal(isBlockedAddress('169.254.1.1'), true, 'the whole 169.254/16 block is metadata-capable');
});

test('a trailing dot is the same name, not a different host', () => {
  assert.equal(isMetadataHost('metadata.google.internal.'), true);
  assert.equal(isMetadataHost('METADATA.GOOGLE.INTERNAL'), true);
});

test('a host whose DNS answer is a metadata address is refused before any request', async () => {
  /** @type {string[]} */
  const calls = [];
  const transport = createProviderClient({
    providerId: 'p1',
    baseUrl: 'https://innocent.test/v1',
    headers: {},
    timeoutMs: 1000,
    retries: 0,
    extraParams: {},
    capabilitiesFor: () => null,
    getKey: async () => KEY,
    fetchImpl: (async (url) => {
      calls.push(String(url));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }),
    lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
  });
  await assert.rejects(transport.listModels(), (error) => {
    assert.ok(error instanceof ProviderFailure);
    assert.equal(error.details.reason, 'private_address');
    return true;
  });
  assert.deepEqual(calls, [], 'no request carried the key to the metadata address');
});

test('a public answer is allowed and the lookup happens once', async () => {
  /** @type {number} */
  let lookups = 0;
  /** @type {string[]} */
  const calls = [];
  const transport = createProviderClient({
    providerId: 'p1',
    baseUrl: 'https://example.test/v1',
    headers: {},
    timeoutMs: 1000,
    retries: 1,
    extraParams: {},
    capabilitiesFor: () => null,
    getKey: async () => KEY,
    fetchImpl: (async (url) => {
      calls.push(String(url));
      return new Response('{"data":[{"id":"m-1"}]}', { status: 200, headers: { 'content-type': 'application/json' } });
    }),
    lookupImpl: async () => {
      lookups += 1;
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  await transport.listModels();
  await transport.listModels();
  assert.equal(calls.length, 2);
  assert.equal(lookups, 1, 'the guard is resolved once per client');
});
