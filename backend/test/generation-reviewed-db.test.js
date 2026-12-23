/**
 * DB self-check for the reviewed (`reviewed_v1`) workflow against the real
 * PostgreSQL 18 schema: the event log, the transactional store, the planned
 * difficulty and the duplicate refusal. Skipped when `DATABASE_URL_APP` is absent
 * or unreachable; never a silent pass.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { createProviderStore } from '../src/repositories/provider.js';
import { createMemorySecretStore } from '../src/secrets/secret-store.js';
import { loadConfig } from '../src/config.js';
import { deleteGuarded } from './fixture-cleanup.js';

const KEY = 'sk-dbrev-0123456789abcdefQRST';
const silent = { info: () => {}, error: () => {} };

/** Connect as the app role, or `null` with the reason when not provisioned. */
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

/** A migrator-role connection, for fixture deletes the app role is forbidden (append-only tables). */
async function migratorConnection() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  return { client, end: () => client.end() };
}

/** One TWK candidate whose `difficultyAiInitial` is a lie: the planned slot difficulty must win. */
function makeQuestion(marker) {
  return {
    stem: `Soal uji ${marker}: deret bertambah dua, berapakah suku berikutnya dari 2, 4, 6?`,
    options: [
      { key: 'A', text: '7' }, { key: 'B', text: '8' }, { key: 'C', text: '9' },
      { key: 'D', text: '10' }, { key: 'E', text: '11' },
    ],
    answerKey: { optionScores: { A: 0, B: 8, C: 0, D: 0, E: 0 }, maxScore: 8, unansweredScore: 0 },
    explanation: 'Deret bertambah dua setiap langkah, sehingga suku berikutnya adalah delapan.',
    difficultyAiInitial: 'hard',
  };
}

/**
 * A transport answer for a fake provider: the generator's candidate, the solver's
 * verdict, or the auditor's decision, chosen from the prompt.
 */
function answer(content) {
  const body = JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
}

test('reviewed_v1: PASS stores the planned difficulty, logs events, and refuses a duplicate', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const secretStore = createMemorySecretStore();
  const store = createProviderStore({ prisma, secretStore, installId: `rev-${Date.now()}`, logger: silent });
  const tag = `d4rev${Date.now()}`;
  const leafId = `TWK.${tag}`;
  const marker = randomUUID().replaceAll('-', '').slice(0, 12);
  await prisma.competency.create({
    data: { id: leafId, test: 'TWK', label: 'latihan', goal: 'latihan', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  const provider = await store.create({
    preset: 'openrouter', baseUrl: 'https://probe.invalid/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: KEY,
  });
  const migrator = await migratorConnection();
  t.after(async () => {
    await prisma.generationJob.deleteMany({ where: { providerId: provider.id } }).catch(() => undefined);
    await store.remove(provider.id).catch(() => undefined);
    const ids = (await prisma.question.findMany({ where: { competencyId: leafId }, select: { id: true } })).map((q) => q.id);
    await deleteGuarded(migrator.client, 'validation_record', 'validation_record_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await deleteGuarded(migrator.client, 'question_version', 'question_version_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await prisma.question.deleteMany({ where: { competencyId: leafId } });
    await prisma.competency.deleteMany({ where: { id: leafId } });
    await migrator.end();
    await db.close();
  });

  const question = makeQuestion(marker);
  /** Refuses the candidate once, then answers it: the first audit says REJECT, the second PASS. */
  let audits = 0;
  const fetchImpl = async (_url, init) => {
    const request = JSON.parse(/** @type {string} */ (init.body));
    const prompt = request.messages[1].content;
    if (prompt.startsWith('Buat')) return answer(JSON.stringify({ questions: [question] }));
    if (prompt.includes('Selesaikan soal latihan berikut')) {
      return answer(JSON.stringify({ selectedOption: 'B', k1: { score: 0 }, k2: { score: 0 }, k3: { score: 0 }, reasoning: 'r' }));
    }
    audits += 1;
    return answer(JSON.stringify(audits === 1
      ? { decision: 'REJECT', issues: [{ category: 'explanation', detail: 'kurang jelas' }], instructions: ['perjelas penjelasan'] }
      : { decision: 'PASS', issues: [], instructions: [] }));
  };

  const { createAiServices } = await import('../src/routes/index.js');
  const { generation } = createAiServices({ prisma, pool: db.pool, secretStore, installId: 'rev', logger: silent, fetchImpl });
  // A planned `easy` slot while the candidate claims `hard`: the plan wins. The job row is created
  // directly so the test never writes the shared `ai_routing` table (the other DB suites do).
  const jobId = `rev-${randomUUID()}`;
  await prisma.generationJob.create({
    data: {
      id: jobId, competencyIdsJson: JSON.stringify([leafId]), count: 1, status: 'queued',
      providerId: provider.id, taskModel: 'm', promptVersion: 'question.twk_2026@3',
      producedCount: 0, quarantinedCount: 0, partial: 0,
      difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
    },
  });
  await generation.runJob(jobId);
  const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
  assert.equal(job.workflowVersion, 'reviewed_v1');
  assert.deepEqual(JSON.parse(job.difficultyPlanJson), { difficulty: 'easy' });

  const events = await prisma.generationAttempt.findMany({ where: { jobId }, orderBy: [{ attemptNo: 'asc' }] });
  assert.deepEqual(events.map((event) => event.kind), ['generated', 'reviewed', 'generated', 'reviewed', 'stored']);
  assert.deepEqual(events.filter((event) => event.kind === 'reviewed').map((event) => event.decision), ['reject', 'pass']);
  const storedEvent = events.at(-1);
  assert.ok(storedEvent.questionId, 'the stored event names its question');
  const [stored] = await prisma.$queryRaw`SELECT "difficultyAiInitial", lifecycle FROM "question" WHERE id = ${storedEvent.questionId}`;
  assert.equal(stored.difficultyAiInitial, 'easy', 'the planned difficulty is stored, not the generator claim');
  assert.equal(stored.lifecycle, 'active');
  const records = await prisma.$queryRaw`SELECT result FROM "validation_record" WHERE "questionId" = ${storedEvent.questionId}`;
  assert.deepEqual(records.map((row) => row.result), ['pass']);

  const report = await generation.getReport(jobId);
  assert.equal(report.status, 'completed');
  assert.equal(report.produced, 1);
  assert.equal(report.regenerationAttempts, 1);
  assert.equal(report.rejected, 1);
  assert.deepEqual(report.byDifficulty, { easy: 1 });
  assert.equal(report.slots[0].status, 'stored');
  assert.deepEqual(report.questions.map((row) => row.questionId), [storedEvent.questionId]);
  assert.equal(report.questions[0].stem, question.stem);
  assert.deepEqual(
    [report.questions[0].slotIndex, report.questions[0].attemptNo, report.questions[0].agent],
    [0, 2, 'A'],
  );
  assert.deepEqual((await generation.getAttempts(jobId)).map((event) => event.kind), events.map((event) => event.kind));

  // The same scene in a second job is refused before storage: the duplicate check is a
  // `duplicate` event, and the bank keeps its one question.
  const second = createAiServices({ prisma, pool: db.pool, secretStore, installId: 'rev2', logger: silent, fetchImpl });
  const againId = `rev2-${randomUUID()}`;
  await prisma.generationJob.create({
    data: {
      id: againId, competencyIdsJson: JSON.stringify([leafId]), count: 1, status: 'queued',
      providerId: provider.id, taskModel: 'm', promptVersion: 'question.twk_2026@3',
      producedCount: 0, quarantinedCount: 0, partial: 0,
      difficultyPlanJson: JSON.stringify({ difficulty: 'easy' }), workflowVersion: 'reviewed_v1',
    },
  });
  await second.generation.runJob(againId);
  const againReport = await second.generation.getReport(againId);
  assert.equal(againReport.produced, 0);
  const againEvents = await prisma.generationAttempt.findMany({ where: { jobId: againId } });
  assert.ok(againEvents.some((event) => event.kind === 'duplicate'), 'the repeated scene is refused as a duplicate');
  const [count] = await prisma.$queryRaw`SELECT count(*)::int AS "n" FROM "question" WHERE "competencyId" = ${leafId}`;
  assert.equal(count.n, 1);
});

test('specialist_v1: the experiment workflow persists and passes the same store', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const secretStore = createMemorySecretStore();
  const store = createProviderStore({ prisma, secretStore, installId: `spc-${Date.now()}`, logger: silent });
  const tag = `d4spc${Date.now()}`;
  const leafId = `TWK.${tag}`;
  const marker = randomUUID().replaceAll('-', '').slice(0, 12);
  await prisma.competency.create({
    data: { id: leafId, test: 'TWK', label: 'latihan', goal: 'latihan', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null },
  });
  const provider = await store.create({
    preset: 'openrouter', baseUrl: 'https://probe.invalid/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: KEY,
  });
  const migrator = await migratorConnection();
  t.after(async () => {
    await prisma.generationJob.deleteMany({ where: { providerId: provider.id } }).catch(() => undefined);
    await store.remove(provider.id).catch(() => undefined);
    const ids = (await prisma.question.findMany({ where: { competencyId: leafId }, select: { id: true } })).map((q) => q.id);
    await deleteGuarded(migrator.client, 'validation_record', 'validation_record_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await deleteGuarded(migrator.client, 'question_version', 'question_version_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await prisma.question.deleteMany({ where: { competencyId: leafId } });
    await prisma.competency.deleteMany({ where: { id: leafId } });
    await migrator.end();
    await db.close();
  });

  // The v4 contract: one rationale per option, no free-text explanation, a 5/0 key.
  const question = {
    stem: `Soal uji ${marker}: deret bertambah dua, berapakah suku berikutnya dari 2, 4, 6?`,
    needsVisual: false,
    options: [
      { key: 'A', text: '7' }, { key: 'B', text: '8' }, { key: 'C', text: '9' },
      { key: 'D', text: '10' }, { key: 'E', text: '11' },
    ],
    answerKey: { optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 }, maxScore: 5, unansweredScore: 0 },
    optionRationale: Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((key) => [key, `alasan opsi ${key} ${marker}`])),
  };
  const checks = {
    answer_key: 'pass', explanation: 'pass', options: 'pass', competency: 'pass',
    difficulty: 'pass', language: 'pass', visual: 'not_applicable',
  };
  let solverCalls = 0;
  const fetchImpl = async (_url, init) => {
    const request = JSON.parse(/** @type {string} */ (init.body));
    const prompt = request.messages[1].content;
    if (prompt.startsWith('Buat')) return answer(JSON.stringify({ questions: [question] }));
    if (prompt.includes('Selesaikan soal latihan berikut')) {
      solverCalls += 1;
      return answer(JSON.stringify({ selectedOption: 'B', k1: { score: 1 }, k2: { score: 1 }, k3: { score: 1 }, reasoning: 'r' }));
    }
    return answer(JSON.stringify({ decision: 'PASS', checks, issues: [], instructions: [] }));
  };

  const { createAiServices } = await import('../src/routes/index.js');
  const { generation } = createAiServices({ prisma, pool: db.pool, secretStore, installId: 'spc', logger: silent, fetchImpl });
  // The row is created directly so the test never writes the shared `ai_routing` table;
  // the workflow column is what the DB constraint must accept.
  const jobId = `spc-${randomUUID()}`;
  await prisma.generationJob.create({
    data: {
      id: jobId, competencyIdsJson: JSON.stringify([leafId]), count: 1, status: 'queued',
      providerId: provider.id, taskModel: 'm', promptVersion: 'question_specialist@1',
      producedCount: 0, quarantinedCount: 0, partial: 0,
      difficultyPlanJson: JSON.stringify({ difficulty: 'medium' }), workflowVersion: 'specialist_v1',
    },
  });
  await generation.runJob(jobId);
  const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
  assert.equal(job.workflowVersion, 'specialist_v1');

  const events = await prisma.generationAttempt.findMany({ where: { jobId }, orderBy: [{ attemptNo: 'asc' }] });
  assert.deepEqual(events.map((event) => event.kind), ['generated', 'reviewed', 'stored']);
  assert.equal(events[0].generatorPromptVersion, 'question_specialist_twk@1');
  assert.equal(events[1].reviewerPromptVersion, 'central_quality_judge@1');
  assert.equal(solverCalls, 1, 'the blind solver runs exactly once for a passing candidate');
  assert.match(events[1].reviewJson, /"judgeUsage"/);
  const review = JSON.parse(events[1].reviewJson);
  assert.equal(review.decision, 'PASS');
  assert.deepEqual(review.band, { total: 3, band: 'medium' });
  assert.ok(events[2].questionId, 'the stored event names its question');
  const report = await generation.getReport(jobId);
  assert.equal(report.status, 'completed');
  assert.equal(report.produced, 1);
  assert.deepEqual(report.byDifficulty, { medium: 1 });
});
