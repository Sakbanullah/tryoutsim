/**
 * D4 self-check: DB-backed pieces (provider store, generation runner) against the
 * real PostgreSQL 18 schema. Skipped when `DATABASE_URL_APP` is absent or
 * unreachable; the skip is reported, never a silent pass.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connect } from '../src/db/client.js';
import { createProviderStore } from '../src/repositories/provider.js';
import { createGenerationService } from '../src/repositories/generation-job.js';
import { createMemorySecretStore } from '../src/secrets/secret-store.js';
import { loadConfig } from '../src/config.js';
import { loadRouting, saveRouting } from '../src/repositories/routing.js';
import { AppError } from '../src/errors.js';
import { deleteGuarded, seedUsableConfig } from './fixture-cleanup.js';

const KEY = 'sk-db-0123456789abcdefQRST';
const silent = { info: () => {}, error: () => {} };

/**
 * A migrator-role connection, for fixture writes and deletes the app role is forbidden (append-only tables).
 * @returns {Promise<{client: import('pg').Client, end: () => Promise<void>}>}
 */
async function migratorConnection() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL || process.env.DATABASE_URL_APP });
  await client.connect();
  return { client, end: () => client.end() };
}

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

/** A unique install id so runs do not collide. */
const installId = `test-${Date.now()}`;

test('provider store: create / update / delete in DB-4 order', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const secretStore = createMemorySecretStore();
  const store = createProviderStore({ prisma, secretStore, installId, logger: silent });
  /** @type {string[]} */
  const created = [];
  t.after(async () => {
    for (const id of created) await prisma.provider.delete({ where: { id } }).catch(() => undefined);
    await db.close();
  });

  const row = await store.create({
    preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: KEY,
  });
  created.push(row.id);
  assert.equal(row.secretRef.keyLast4, 'QRST');
  assert.equal([...secretStore._entries.values()][0], KEY, 'the key is in the store, not the row');
  const stored = await prisma.secretRef.findUnique({ where: { providerId: row.id } });
  assert.equal(JSON.stringify(stored).includes(KEY), false, 'the key reached secret_ref');
  assert.equal(await store.readKey(row.id), KEY);

  const updated = await store.update(row.id, { key: `${KEY}2` });
  assert.equal(updated.secretRef.keyLast4, 'RST2');
  assert.equal(updated.testedAt, null);

  await store.remove(row.id);
  created.pop();
  assert.equal(await store.get(row.id), null);
  assert.equal(secretStore._entries.size, 0, 'the credential was purged after the row');
  await assert.rejects(store.remove(row.id), (error) => error instanceof AppError && error.code === 'NOT_FOUND');
});

test('generation: batches, partial output and the report', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const secretStore = createMemorySecretStore();
  const store = createProviderStore({ prisma, secretStore, installId, logger: silent });
  // The route's leaf check is not exercised here; a leaf created by this test grounds the prompt. There is no seed
  // script, so every fixture supplies its own rows.
  const tag = `d4g${Date.now()}`;
  const leafId = `TWK.${tag}`;
  await prisma.competency.create({ data: { id: leafId, test: 'TWK', label: 'latihan', goal: 'latihan', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null } });
  const leaf = await prisma.competency.findFirst({ where: { id: leafId } });
  t.after(async () => {
    await prisma.competency.deleteMany({ where: { id: leafId } }).catch(() => undefined);
  });

  const provider = await store.create({
    preset: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: KEY,
  });
  let calls = 0;
  t.after(async () => {
    await prisma.generationJob.deleteMany({ where: { providerId: provider.id } }).catch(() => undefined);
    await store.remove(provider.id).catch(() => undefined);
    await db.close();
  });
  // Mark the pair tested without a network call: the runner only reads `testedAt`. A manual `maxContext` of 4500 is
  // below the full batch (5 × 2000) but still holds two questions, so `planBatches` turns count 4 into [2, 2] — one
  // batch that succeeds and one that fails, which is what partial output (GENERATION_JOBS §3) needs.
  await prisma.provider.update({
    where: { id: provider.id },
    data: {
      testedAt: '2026-11-10T00:00:00.000Z',
      capabilityFlagsJson: JSON.stringify({ maxContext: { value: 4500, source: 'manual' } }),
    },
  });
  await saveRouting(prisma, { default: { providerId: provider.id, modelId: 'm' } });

  /** @type {{tx: any, input: any}[]} */
  let inserted = [];
  const generation = createGenerationService({
    prisma,
    loadRouting: () => loadRouting(prisma),
    logger: silent,
    seams: {
      readKey: store.readKey,
      transportFor: () => ({
        chat: async () => {
          calls += 1;
          if (calls === 1) return { content: JSON.stringify({ questions: [{ stem: 'a' }, { stem: 'b' }] }) };
          return { content: 'not json at all' };
        },
      }),
      loadCompetency: async (id) => ({ id, test: 'TWK', label: 'l', goal: 'g' }),
      // The report's draft list reads each stem through this seam (a drafted question's text must reach the list).
      findQuestionBriefs: async (questionIds) => new Map(questionIds.map((id) => [id, { questionId: id, stem: 'Soal', lifecycle: 'active' }])),
      insertDraft: async (_tx, input) => {
        inserted.push({ tx: _tx, input });
        return `${input.batchId}-q${input.index}`;
      },
    },
  });

  // A competency leaf must exist for the route's check; pick any leaf.
  const { jobId } = await generation.createJob({ competencyIds: [leaf.id], count: 4 });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const row = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (row.status === 'completed' || row.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const report = await generation.getReport(jobId);
  assert.equal(report.status, 'completed');
  assert.equal(report.partial, true, 'one batch failed, one produced');
  assert.equal(report.produced, 2);
  assert.equal(inserted.length, 2);
  assert.equal(report.failed, 2, 'the failed batch was asked for 2 questions, none of which exists');
  assert.equal(report.rejected, 0);
  assert.equal(report.created, 2);
  // The job report names every stored question: each id carries the brief the seam returned, and all are `active`.
  assert.equal(report.questions.length, 2);
  assert.ok(report.questions.every((q) => q.stem === 'Soal' && q.lifecycle === 'active'), 'the report lists each stored question with its stem');
  assert.equal(report.questions[0].questionId, `${jobId}-b1-q0`, 'the report keeps the ids the seam stored');
  // The counting lines live in the stored reference, never in what the report says the provider returned.
  const batches = await prisma.generationBatch.findMany({ where: { jobId } });
  assert.ok(batches.some((batch) => batch.rawResponseRef?.includes('[counts: failed=2]')), 'a failed batch records its size');
  assert.ok(report.batches.every((batch) => !/(counts|rejected|unparsed):/.test(batch.rawResponseRef ?? '')), 'the wire carries provider text only');
});

test('provider delete is refused with 409 while a job is queued', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const store = createProviderStore({ prisma, secretStore: createMemorySecretStore(), installId, logger: silent });
  const provider = await store.create({
    preset: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: null,
  });
  t.after(async () => {
    await prisma.generationJob.deleteMany({ where: { providerId: provider.id } }).catch(() => undefined);
    await store.remove(provider.id).catch(() => undefined);
    await db.close();
  });
  const job = await prisma.generationJob.create({
    data: {
      id: `d4-${Date.now()}`, competencyIdsJson: '[]', count: 1, status: 'queued', providerId: provider.id,
      taskModel: 'm', promptVersion: 'test', producedCount: 0, quarantinedCount: 0, partial: 0,
      createdAt: new Date().toISOString(),
    },
  });
  await assert.rejects(store.remove(provider.id), (error) => error instanceof AppError && error.code === 'CONFLICT');
  assert.notEqual(await store.get(provider.id), null, 'the provider survives the refused delete');
  await prisma.generationJob.delete({ where: { id: job.id } });
});

test('AUD-95: the AI seam stores a passing question active with its record, and writes nothing for a refused one', { skip: !process.env.DATABASE_URL_APP && 'DATABASE_URL_APP is not set' }, async (t) => {
  const { db, reason } = await database();
  if (db === null) return t.skip(reason);
  const prisma = /** @type {any} */ (db.prisma);
  const secrets = createMemorySecretStore();
  const store = createProviderStore({ prisma, secretStore: secrets, installId, logger: silent });
  const tag = `d4a${Date.now()}`;
  const leafId = `TIU.${tag}`;
  // A unique non-numeric marker for this run. Duplicate identity strips every digit (V-08b, `candidateHash`), so a tag
  // made of digits would make two runs of this test look like the same scene and the later run would be refused.
  const marker = randomUUID().replaceAll('-', '').slice(0, 12);
  const good = {
    stem: `Soal uji ${marker}: deret bertambah dua, berapakah suku berikutnya dari 2, 4, 6?`,
    options: [{ key: 'A', text: '7' }, { key: 'B', text: '8' }, { key: 'C', text: '9' }, { key: 'D', text: '10' }, { key: 'E', text: '11' }],
    answerKey: { optionScores: { A: 0, B: 8, C: 0, D: 0, E: 0 }, maxScore: 8, unansweredScore: 0 },
    explanation: 'Deret bertambah dua setiap langkah, sehingga suku berikutnya adalah delapan.',
    difficultyAiInitial: 'medium',
  };
  const refused = { ...good, stem: '' };
  await prisma.competency.create({ data: { id: leafId, test: 'TIU', label: 'uji', goal: 'uji', tier: 'EVIDENCE-BACKED-NOT-CPNS-2026', parentId: null } });
  // The seam reads the live scoring version from a usable CPNS config; a fresh database has none.
  const configId = await seedUsableConfig(prisma, tag);
  const provider = await store.create({
    preset: 'openrouter', baseUrl: 'https://probe.invalid/v1', defaultModel: 'm',
    timeoutMs: 1000, headers: {}, extraParams: {}, key: KEY,
  });
  const previousRouting = await loadRouting(prisma);
  // The teardown must remove the question's append-only rows too: `validation_record` and `question_version` are
  // `ENABLE ALWAYS`, so the app role cannot delete them, and their FK (`ON DELETE RESTRICT`) would otherwise keep the
  // question row alive. A swallowed failure is how fixture rows accumulated and how the next run's near-duplicate
  // check started refusing a fresh candidate. Delete through the migrator, stepping over each guard like the purge does.
  const migrator = await migratorConnection();
  t.after(async () => {
    await prisma.generationJob.deleteMany({ where: { providerId: provider.id } }).catch(() => undefined);
    await store.remove(provider.id).catch(() => undefined);
    await saveRouting(prisma, previousRouting).catch(() => undefined);
    const ids = (await prisma.question.findMany({ where: { competencyId: leafId }, select: { id: true } })).map((q) => q.id);
    await deleteGuarded(migrator.client, 'validation_record', 'validation_record_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await deleteGuarded(migrator.client, 'question_version', 'question_version_append_only', '"questionId" = ANY($1::text[])', [ids]);
    await prisma.question.deleteMany({ where: { competencyId: leafId } });
    await prisma.competency.deleteMany({ where: { id: leafId } });
    await prisma.examConfig.deleteMany({ where: { id: configId } });
    await migrator.end();
    await db.close();
  });
  await prisma.provider.update({ where: { id: provider.id }, data: { testedAt: '2026-11-10T00:00:00.000Z' } });
  await saveRouting(prisma, { default: { providerId: provider.id, modelId: 'm' } });

  const { createAiServices } = await import('../src/routes/index.js');
  const { generation } = createAiServices({
    prisma, pool: db.pool,
    // The transport reads the key at send time through the same store the provider row was created with.
    secretStore: secrets,
    installId, logger: silent,
    // The transport answers one valid candidate, one invalid one and one entry that is not an object at all.
    // SEC-04 resolves the base host; a test name does not exist in DNS, so answer it here.
    lookupImpl: async () => [{ address: '203.0.113.7', family: 4 }],
    lookupImpl: async () => [{ address: '203.0.113.7', family: 4 }],
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => null },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [good, refused, 'junk'] }) }, finish_reason: 'stop' }] }),
    }),
  });
  const { jobId } = await generation.createJob({ competencyIds: [leafId], count: 3 });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const row = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (row.status === 'completed' || row.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const report = await generation.getReport(jobId);
  assert.equal(report.status, 'completed');
  assert.deepEqual(
    { produced: report.produced, created: report.created, rejected: report.rejected, failed: report.failed, unparsed: report.unparsed },
    { produced: 1, created: 2, rejected: 1, failed: 2, unparsed: 1 },
    'one stored, one refused by a check, one entry not identifiable as a question, two never delivered',
  );
  assert.equal(report.questions.length, 1);
  const [stored] = await prisma.$queryRaw`SELECT lifecycle, "dynamicEligible", "contentHash" FROM "question" WHERE id = ${report.questions[0].questionId}`;
  assert.equal(stored.lifecycle, 'active', 'a generated question is stored active, never a draft');
  assert.equal(stored.dynamicEligible, 1);
  // The record must exist, be a pass, and belong to the content stored now (AUD-95 §3.3).
  const records = await prisma.$queryRaw`SELECT result, "contentHash" FROM "validation_record" WHERE "questionId" = ${report.questions[0].questionId}`;
  assert.deepEqual(records.map((r) => [r.result, r.contentHash]), [['pass', stored.contentHash]]);
  // The refused candidate leaves no row behind (its stem was empty): only the stored question exists in this leaf.
  const [count] = await prisma.$queryRaw`SELECT count(*)::int AS "n" FROM "question" WHERE "competencyId" = ${leafId}`;
  assert.equal(count.n, 1);

  // A second batch repeats the same scene with new figures only. It is stored `rejected`, not inserted: the provider
  // varies numbers, not scenes, and the bank must not fill with the same question twice (V-08 on the candidate hash).
  const sameScene = {
    ...good,
    stem: `Soal uji ${marker}: deret bertambah dua, berapakah suku berikutnya dari 3, 5, 7?`,
    explanation: 'Deret bertambah dua setiap langkah, sehingga suku berikutnya adalah sembilan.',
  };
  const second = createAiServices({
    prisma, pool: db.pool, secretStore: secrets, installId, logger: silent,
    lookupImpl: async () => [{ address: '203.0.113.7', family: 4 }],
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => null },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [sameScene] }) }, finish_reason: 'stop' }] }),
    }),
  });
  const again = await second.generation.createJob({ competencyIds: [leafId], count: 1 });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const row = await prisma.generationJob.findUnique({ where: { id: again.jobId } });
    if (row.status === 'completed' || row.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const againReport = await second.generation.getReport(again.jobId);
  assert.deepEqual({ created: againReport.created, rejected: againReport.rejected }, { created: 1, rejected: 1 },
    'the same scene with new figures is refused as a duplicate');
  const [after] = await prisma.$queryRaw`SELECT count(*)::int AS "n" FROM "question" WHERE "competencyId" = ${leafId}`;
  assert.equal(after.n, 1);
});
