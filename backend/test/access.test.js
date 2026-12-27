/**
 * The admin boundary (AUD-135): every management prefix needs the owner session; learner prefixes stay open. An
 * unknown prefix defaults to admin, so a module added later cannot silently widen the public surface.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAdminPath, normalisePath } from '../src/auth/access.js';

test('a trailing slash is not a different path', () => {
  assert.equal(normalisePath('/bootstrap/'), '/bootstrap');
  assert.equal(normalisePath('/sessions//'), '/sessions');
  assert.equal(normalisePath('/'), '/');
  assert.equal(isAdminPath('GET', '/bootstrap/'), false);
  assert.equal(isAdminPath('GET', '/sessions/ses_1/'), false);
});

test('learner routes are public; management routes are owner-only', () => {
  for (const path of ['/health', '/bootstrap', '/competencies', '/latihan/submateri', '/sessions/ses_1', '/sessions', '/analytics', '/recommendations/drill', '/notifications', '/notifications/n1']) {
    assert.equal(isAdminPath('GET', path), false, path);
  }
  for (const path of ['/exam-configs', '/exam-configs/cpns/approval', '/providers', '/ai-routing', '/generation-jobs', '/questions', '/questions/q1', '/purge', '/purge/preview']) {
    assert.equal(isAdminPath('GET', path), true, path);
  }
});

test('materials are owner-only; packages are readable by a learner and writable only by the owner', () => {
  // SEC-09: a draft body and its version history are not learner content; the learner offer is class L.
  assert.equal(isAdminPath('GET', '/materials'), true);
  assert.equal(isAdminPath('GET', '/materials/m1'), true);
  assert.equal(isAdminPath('GET', '/recommendations/materials'), false);
  assert.equal(isAdminPath('POST', '/materials'), true);
  assert.equal(isAdminPath('PATCH', '/materials/m1'), true);
  assert.equal(isAdminPath('GET', '/packages'), false);
  assert.equal(isAdminPath('GET', '/packages/pkg_1'), false);
  assert.equal(isAdminPath('POST', '/packages'), true);
  assert.equal(isAdminPath('DELETE', '/packages/pkg_1'), true);
  // The start route is the learner entry: it must resolve the participant cookie and bind the session to it (SEC-02).
  assert.equal(isAdminPath('POST', '/packages/pkg_1/sessions'), false);
  assert.equal(isAdminPath('POST', '/packages/pkg_1/sessions/'), false);
  assert.equal(isAdminPath('POST', '/packages/pkg_1/retire'), true);
});

test('auth entry points are public except password rotation, and unknown routes default to admin', () => {
  for (const path of ['/auth/setup', '/auth/login', '/auth/logout', '/auth/status']) {
    assert.equal(isAdminPath('POST', path), false, path);
  }
  assert.equal(isAdminPath('POST', '/auth/password'), true);
  assert.equal(isAdminPath('GET', '/a-module-added-later'), true);
});
