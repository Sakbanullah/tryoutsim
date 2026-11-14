/**
 * A session's snapshot names exactly its own roster: no question of another package's stock, no question beyond the
 * package's `itemCount` (PACKAGE_SPECIFICATION §1, §2, §4.3; VALIDATION `package.itemCount`), and every frozen id
 * exists in `question` and is answerable.
 *
 * Regression: `createSession` passed the *eligible* stock to `buildSnapshot` instead of the selected roster, so the
 * snapshot carried every eligible question in the bank — including other fixtures' questions — and `saveAnswer`
 * rejected an answer to a frozen id that was not in `session.rosterJson` as `membership`.
 *
 * Skipped when `DATABASE_URL_APP` is absent or unreachable; the skip is reported, never a silent pass.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { createSession, loadRunner, saveAnswer } from '../src/repositories/session.js';
import { assertUsableConfigRemains, deleteGuarded, lockExamConfigs } from './fixture-cleanup.js';

const SKIP = !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set';

/** A `configVersion` above the seed's (≈1.5e9) so this fixture's config outranks every usable one. */
const VERSION = 2_000_000_000;
/** The probe question's id prefix; it carries the `TRACE` token so it cannot collide with another fixture's. */
const TRACE = '30';

/**
 * One fixture package: its own competency, `count` TWK questions, optionally its own pinning config and one extra
 * question in the same competency.
 * @param {any} prisma
 * @param {string} tag
 * @param {{suffix: string, count: number, pinned: boolean, probe: boolean}} input
 * @returns {Promise<{pkg: object, version: object, competencyId: string}>}
 */
async function packageFixture(prisma, tag, { suffix, count, pinned, probe }) {
  const competencyId = `TWK.${tag}${suffix}`;
  await prisma.competency.create({ data: { id: competencyId, test: 'TWK', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null } });
  const question = (id) => prisma.question.create({ data: {
    id, test: 'TWK', competencyId, stimulus: '', stem: `s${id}`, difficultyAiInitial: 'easy', lifecycle: 'active', dynamicEligible: 1,
    optionsJson: JSON.stringify({ options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })) }),
    answerKeyJson: JSON.stringify({ optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5, scoringVersion: 1 }),
    explanation: 'e', provenanceJson: JSON.stringify({ kind: 'human' }), contentHash: `h-${id}`, taxonomyVersion: '2026', contentVersion: 1,
  } });
  for (let i = 0; i < count; i += 1) await question(`q-${tag}${suffix}-${i}`);
  if (probe) await question(`q-${TRACE}${tag}${suffix}`);
  let pin = { examConfigId: null, examConfigVersion: null };
  if (pinned) {
    const id = `cfg-${tag}`;
    await prisma.examConfig.create({ data: {
      id, pathway: 'CPNS', examYear: 2026, state: 'provisional', dataProvenance: 'seed', durationMinutes: 1,
      itemCount: count, twkCount: count, tiuCount: 0, tkpCount: 0, twkWeight: 5, tiuWeight: 5, tkpWeightMin: 1, tkpWeightMax: 5,
      maxScore: count * 5, notice: 'UNV-01 uji', scoringVersion: 1, configVersion: VERSION, regulatoryBasisHash: `rh-${tag}`,
    } });
    pin = { examConfigId: id, examConfigVersion: VERSION };
  }
  await prisma.package.create({ data: { id: `pkg-${tag}${suffix}`, mode: 'tryout', source: 'custom', retiredAt: null } });
  const version = await prisma.packageVersion.create({ data: {
    packageId: `pkg-${tag}${suffix}`, version: 1, titleId: `paket ${suffix}`, createdAt: new Date().toISOString(),
    definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: count }), ...pin,
  } });
  return { pkg: { id: `pkg-${tag}${suffix}`, mode: 'tryout', retiredAt: null }, version, competencyId };
}

test('a session freezes exactly its own roster, and every frozen id exists and is answerable', { skip: SKIP }, async (t) => {
  const db = connect(loadConfig());
  const prisma = /** @type {any} */ (db.prisma);
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const tag = `ro${Date.now()}`;
  /** @type {string[]} */
  const sessions = [];
  t.after(async () => {
    for (const id of sessions) await prisma.$queryRaw`SELECT tryoutsim.delete_session(${id})`.catch(() => undefined);
    await client.query('BEGIN');
    try {
      await lockExamConfigs(client);
      await client.query('DELETE FROM "exam_config" WHERE "id" = $1', [`cfg-${tag}`]);
      await assertUsableConfigRemains(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
    for (const suffix of ['a', 'z']) await deleteGuarded(client, 'package_version', 'package_version_append_only', '"packageId" = $1', [`pkg-${tag}${suffix}`]).catch(() => undefined);
    await prisma.package.deleteMany({ where: { id: { in: [`pkg-${tag}a`, `pkg-${tag}z`] } } }).catch(() => undefined);
    await prisma.question.deleteMany({ where: { competencyId: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await prisma.competency.deleteMany({ where: { id: { startsWith: `TWK.${tag}` } } }).catch(() => undefined);
    await client.end();
    await db.close();
  });

  const a = await packageFixture(prisma, tag, { suffix: 'a', count: 2, pinned: true, probe: false });
  const b = await packageFixture(prisma, tag, { suffix: 'z', count: 2, pinned: false, probe: true });
  // Each package names its own competency, as a `submateri` definition does, so its stock is exactly its own questions
  // whatever else the shared bank holds. The version is passed in, never written: `package_version` is immutable.
  const start = (fixture) => createSession(prisma, {
    pkg: fixture.pkg,
    version: { ...fixture.version, definitionJson: JSON.stringify({ kind: 'subtest', test: 'TWK', itemCount: 2, competencyIds: [fixture.competencyId] }) },
  }, 'tryout', new Date().toISOString());

  /** Every property the defect breaks, for one session. */
  const assertRoster = async (session, own) => {
    const frozen = (await loadRunner(prisma, session.id, Date.now())).questions.map((q) => q.questionId);
    assert.deepEqual(frozen, JSON.parse(session.rosterJson), 'the snapshot carries exactly the roster, not the eligible stock');
    assert.equal(frozen.length, 2, 'the roster is the package itemCount');
    assert.ok(frozen.every((id) => own.test(id)), `froze a question outside the package, got ${JSON.stringify(frozen)}`);
    const found = await prisma.$queryRaw`SELECT "id" FROM "question" WHERE "id" = ANY(${frozen}::text[])`;
    assert.equal(found.length, frozen.length, 'every frozen id exists in the live bank');
    await saveAnswer(prisma, session.id, { questionId: frozen[0], selected: 'B', flagged: false, elapsedActiveMs: 1 }, Date.now(), new Date().toISOString());
    return frozen;
  };

  const { session: fromB } = await start(b);
  sessions.push(fromB.id);
  console.log('FR', fromB.id, fromB.rosterJson);
  const [snap] = await prisma.$queryRaw`SELECT "questionsJson" FROM "session_snapshot" WHERE "sessionId" = ${fromB.id}`;
  console.log('SN', JSON.parse(snap.questionsJson).map((q) => q.questionId));
  const frozenB = await assertRoster(fromB, new RegExp(`^q-${tag}z-\\d$|^q-${TRACE}${tag}z$`));

  const { session: fromA } = await start(a);
  sessions.push(fromA.id);
  // Package a holds two questions plus one probe in the same competency: any of the three is its own stock.
  const frozenA = await assertRoster(fromA, new RegExp(`^q-${tag}a-\\d$|^q-${TRACE}${tag}a$`));
  assert.ok(frozenA.every((id) => !frozenB.includes(id)), "package a never freezes package b's question");
});
