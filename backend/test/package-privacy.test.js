/**
 * A weakness drill names its creator's weak competencies, so it is visible only to that participant (SEC-08): never in
 * the shared snapshot, never in another participant's list, never openable by id.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPackageVisibleTo, isPersonalPackage, requirePackageAccess } from '../src/repositories/package.js';

const DRILL = JSON.stringify({ kind: 'submateri', test: 'TWK', itemCount: 10, competencyIds: ['twk-bahasa'], repeatPolicy: 'allow_repeat' });
const TRYOUT = JSON.stringify({ kind: 'full', test: null, itemCount: 110, competencyIds: [] });

test('a drill definition is personal, a tryout definition is not, and broken JSON is not', () => {
  assert.equal(isPersonalPackage(DRILL), true);
  assert.equal(isPersonalPackage(TRYOUT), false);
  assert.equal(isPersonalPackage('not json'), false);
});

test('the owner surface sees a drill; a participant sees only their own', () => {
  assert.equal(isPackageVisibleTo({ definitionJson: DRILL, ownerParticipantId: 'a' }, undefined), true);
  assert.equal(isPackageVisibleTo({ definitionJson: DRILL, ownerParticipantId: 'a' }, 'a'), true);
  assert.equal(isPackageVisibleTo({ definitionJson: DRILL, ownerParticipantId: 'a' }, 'b'), false);
  assert.equal(isPackageVisibleTo({ definitionJson: DRILL, ownerParticipantId: null }, 'b'), false, 'an orphan drill is nobody’s');
  assert.equal(isPackageVisibleTo({ definitionJson: TRYOUT, ownerParticipantId: 'a' }, 'b'), true, 'a catalogue package is shared');
});

test('opening another participant’s drill is a not-found, not a permission hint', async () => {
  /** @type {string[]} */
  const seen = [];
  const prisma = {
    session: {
      findFirst: async ({ where }) => {
        seen.push(where.packageId);
        return { participantId: 'a' };
      },
    },
  };
  const found = { pkg: { id: 'pkg-drill-1' }, version: { definitionJson: DRILL } };
  await requirePackageAccess(/** @type {any} */ (prisma), found, 'a');
  await assert.rejects(requirePackageAccess(/** @type {any} */ (prisma), found, 'b'), (error) => {
    assert.equal(error.code, 'NOT_FOUND');
    return true;
  });
  await requirePackageAccess(/** @type {any} */ (prisma), found, undefined);
  assert.deepEqual(seen, ['pkg-drill-1', 'pkg-drill-1'], 'the owner surface never looks up an owner');
});
