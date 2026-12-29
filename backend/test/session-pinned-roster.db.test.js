/**
 * A pinned roster follows the same rules as a drawn one (SEC-13, PACKAGE_SPECIFICATION §4): a repeated
 * id fills one slot, a question outside the definition's test is never seated, and a test that cannot
 * reach its count reports the test — never a question id — as the shortfall.
 *
 * Runs against the test database; skipped when `DATABASE_URL_APP` is absent or unreachable.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { createSession, loadRunner } from '../src/repositories/session.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';

/** Connect as the app role, or `null` with the reason. */
async function database() {
  if (!process.env.DATABASE_URL_APP) return { db: null, reason: 'DATABASE_URL_APP is not set' };
  try {
    const db = connect(loadConfig());
    await db.prisma.$queryRaw`SELECT 1`;
    return { db, reason: '' };
  } catch (error) {
    return { db: null, reason: `database unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Two TWK questions plus one TIU question, one provisional config, one package pinned to `questionIds`.
 * @param {any} prisma
 * @param {{tag: string, questionIds: (ids: {twk: string[], tiu: string}) => string[], itemCount: number}} input
 * @returns {Promise<{pkg: object, version: object, ids: {twk: string[], tiu: string}}>}
 */
async function fixture(prisma, { tag, questionIds, itemCount }) {
  const ids = { twk: [`q-${tag}-0`, `q-${tag}-1`], tiu: `q-${tag}-tiu` };
  // The competencies come first: `question.competencyId` is a foreign key.
  await prisma.competency.create({
    data: { id: `TWK.${tag}`, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  await prisma.competency.create({
    data: { id: `TIU.${tag}`, test: 'TIU', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  for (const [index, id] of ids.twk.entries()) {
    await prisma.question.create({
      data: {
        id, test: 'TWK', competencyId: `TWK.${tag}`, stimulus: '', stem: `s${index}`,
        optionsJson: JSON.stringify({ options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })) }),
        answerKeyJson: JSON.stringify({ optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5, scoringVersion: 1 }),
        explanation: 'e', difficultyAiInitial: 'easy', lifecycle: 'active', dynamicEligible: 1,
        provenanceJson: JSON.stringify({ kind: 'human' }), contentHash: `h-${tag}-${index}`, taxonomyVersion: '2026', contentVersion: 1,
      },
    });
  }
  await prisma.question.create({
    data: {
      id: ids.tiu, test: 'TIU', competencyId: `TIU.${tag}`, stimulus: '', stem: 't',
      optionsJson: JSON.stringify({ options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })) }),
      answerKeyJson: JSON.stringify({ optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5, scoringVersion: 1 }),
      explanation: 'e', difficultyAiInitial: 'easy', lifecycle: 'active', dynamicEligible: 1,
      provenanceJson: JSON.stringify({ kind: 'human' }), contentHash: `h-${tag}-tiu`, taxonomyVersion: '2026', contentVersion: 1,
    },
  });
  await prisma.examConfig.create({
    data: {
      id: `cfg-${tag}`, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: null,
      itemCount, twkCount: itemCount, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: itemCount * 5, notice: `UNV-01 ${tag}`, scoringVersion: 1, configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const version = await prisma.packageVersion.create({
    data: {
      packageId: `pkg-${tag}`, version: 1, titleId: `paket ${tag}`, createdAt: new Date().toISOString(),
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount, questionIds: questionIds(ids) }),
      examConfigId: `cfg-${tag}`, examConfigVersion: 1,
    },
  });
  return { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version, ids };
}

/** Remove everything a case created, in foreign-key order. */
async function cleanup(prisma, tag) {
  await prisma.packageVersion.deleteMany({ where: { packageId: { startsWith: `pkg-${tag}` } } }).catch(() => undefined);
  for (const prefix of ['q-', 'TWK.', 'TIU.', 'cfg-', 'pkg-']) {
    const table = { 'q-': 'question', 'TWK.': 'competency', 'TIU.': 'competency', 'cfg-': 'examConfig', 'pkg-': 'package' }[prefix];
    const column = { question: 'id', competency: 'id', examConfig: 'id', package: 'id' }[table];
    await prisma[table].deleteMany({ where: { [column]: { startsWith: `${prefix}${tag}` } } }).catch(() => undefined);
  }
}

test('a pinned roster accepts each id once and seats the roster in authored order', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `pin${Date.now()}`;
  t.after(async () => {
    try {
      await cleanup(prisma, tag);
    } finally {
      await db.close().catch(() => {});
    }
  });

  const { pkg, version, ids } = await fixture(prisma, {
    tag,
    itemCount: 2,
    questionIds: (q) => [q.twk[1], q.twk[0]],
  });
  const { session } = await createSession(prisma, { pkg, version }, 'tryout', new Date().toISOString());
  const runner = await loadRunner(prisma, session.id, Date.parse('2026-12-28T08:00:00.000Z'));
  assert.deepEqual(runner.questions.map((q) => q.questionId), [ids.twk[1], ids.twk[0]], 'authored order is kept');
});

test('a repeated pinned id fills one slot instead of failing at submit (SEC-13)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `pin${Date.now()}d`;
  t.after(async () => {
    try {
      await cleanup(prisma, tag);
    } finally {
      await db.close().catch(() => {});
    }
  });

  const { pkg, version } = await fixture(prisma, {
    tag,
    itemCount: 2,
    // The same question pinned twice may not occupy both slots.
    questionIds: (q) => [q.twk[0], q.twk[0]],
  });
  await assert.rejects(
    () => createSession(prisma, { pkg, version }, 'tryout', new Date().toISOString()),
    (error) => {
      assert.equal(error.code, 'CONFLICT');
      assert.deepEqual(error.details.shortfall, [{ test: 'TWK', required: 2, eligible: 1 }]);
      return true;
    },
  );
});

test('a pinned question outside the definition test reports the test, not the question id (SEC-13)', { skip: SKIP }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `pin${Date.now()}w`;
  t.after(async () => {
    try {
      await cleanup(prisma, tag);
    } finally {
      await db.close().catch(() => {});
    }
  });

  const { pkg, version } = await fixture(prisma, {
    tag,
    itemCount: 2,
    // A TIU question cannot fill a TWK package.
    questionIds: (q) => [q.twk[0], q.tiu],
  });
  await assert.rejects(
    () => createSession(prisma, { pkg, version }, 'tryout', new Date().toISOString()),
    (error) => {
      assert.equal(error.code, 'CONFLICT');
      assert.deepEqual(error.details.shortfall, [{ test: 'TWK', required: 2, eligible: 1 }]);
      return true;
    },
  );
});
