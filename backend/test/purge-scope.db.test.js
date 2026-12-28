/**
 * Scope purge against the real schema (AUD-130): the question scope must delete the sessions that answered the question
 * before the question itself, and it must find those sessions through `answer_sheet`, not by treating the question id
 * as a session id. The plan-only test could not see this.
 *
 * Runs against the isolated test database (`scripts/test-env.sh`); skipped when no database is set.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { createSession, saveAnswer } from '../src/repositories/session.js';
import { createPurgeService } from '../src/repositories/purge.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';
const silent = { info: () => {}, error: () => {} };

/** One statement as the migrator role (package versions are append-only for the app role). Tests only. */
async function withMigrator(sql, params) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

/**
 * Two TWK questions, one provisional config pinned by one package.
 * @param {any} prisma
 * @param {string} tag
 * @returns {Promise<{pkg: object, version: object, questionIds: string[]}>}
 */
async function fixture(prisma, tag) {
  await prisma.competency.create({
    data: { id: `TWK.${tag}`, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  const questionIds = [`q-${tag}-0`, `q-${tag}-1`];
  for (const [index, id] of questionIds.entries()) {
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
  await prisma.examConfig.create({
    data: {
      id: `cfg-${tag}`, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: null,
      itemCount: 2, twkCount: 2, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: 10, notice: `UNV-01 ${tag}`, scoringVersion: 1, configVersion: 1, regulatoryBasisHash: `rh-${tag}`,
    },
  });
  await prisma.package.create({ data: { id: `pkg-${tag}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const version = await prisma.packageVersion.create({
    data: {
      packageId: `pkg-${tag}`, version: 1, titleId: `paket ${tag}`, createdAt: new Date().toISOString(),
      definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 2, questionIds }),
      examConfigId: `cfg-${tag}`, examConfigVersion: 1,
    },
  });
  return { pkg: { id: `pkg-${tag}`, mode: 'tryout', retiredAt: null }, version, questionIds };
}

test('a question purge deletes the answering session before the question (AUD-130)', { skip: SKIP }, async (t) => {
  const db = connect(loadConfig());
  const prisma = /** @type {any} */ (db.prisma);
  const tag = `purgeq${Date.now()}`;
  const { pkg, version, questionIds } = await fixture(prisma, tag);
  const [doomed] = questionIds;
  const now = Date.parse('2026-12-26T09:00:00.000Z');
  const { session } = await createSession(prisma, { pkg, version }, 'tryout', new Date(now).toISOString());
  await saveAnswer(prisma, session.id, { questionId: doomed, selected: 'B', flagged: false }, now + 10, new Date(now + 10).toISOString());

  t.after(async () => {
    await prisma.$queryRaw`SELECT tryoutsim.delete_session(${session.id})`.catch(() => undefined);
    await prisma.question.deleteMany({ where: { id: { in: questionIds } } }).catch(() => undefined);
    await withMigrator('DELETE FROM "package_version" WHERE "packageId" = $1', [pkg.id]).catch(() => undefined);
    await prisma.package.deleteMany({ where: { id: pkg.id } }).catch(() => undefined);
    await prisma.examConfig.deleteMany({ where: { id: `cfg-${tag}` } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: `TWK.${tag}` } }).catch(() => undefined);
    await db.close();
  });

  const service = createPurgeService({ pool: db.pool, logger: silent });
  // The question route deletes through this path with the guard bypass the history tables require (PURGE_SPEC §3.2).
  const result = await service.purge({ scope: 'question', targetIds: [doomed], allowTriggerBypass: true });
  const byKey = new Map(result.categories.map((category) => [category.key, category.count]));
  assert.equal(byKey.get('sessions'), 1, 'the session that answered the question was deleted');
  assert.equal(byKey.get('questions'), 1, 'the question was deleted after its session');
  assert.equal(await prisma.session.count({ where: { id: session.id } }), 0);
  assert.equal(await prisma.question.count({ where: { id: doomed } }), 0);
  assert.equal(await prisma.question.count({ where: { id: questionIds[1] } }), 1, 'the other question stays');
});
