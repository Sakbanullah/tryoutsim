/**
 * Generate 110 fresh tryout questions (TWK 30, TIU 35, TKP 45) through the
 * reviewed_v1 pipeline against the configured DeepSeek combo provider.
 *
 * Usage: GENERATION_SLOT_CONCURRENCY=2 node scripts/generate-110.mjs
 *
 * Creates only the three generation jobs; existing questions, packages and
 * configs are untouched. Polls until every job settles, then prints reports.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..');
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trim().startsWith('#'))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);

for (const [key, value] of Object.entries(env)) {
  if (key.startsWith('DATABASE_URL')) process.env[key] = value;
}
process.env.PG_SSL_NO_VERIFY = 'true';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
process.env.NODE_ENV = 'test';
process.env.HOST = '127.0.0.1';
// Supabase session-mode pooler caps this project at 15 sessions.
process.env.PGPOOL_MAX = '4';

const { loadConfig } = await import('../src/config.js');
const { connect } = await import('../src/db/client.js');
const { createWindowsCredentialStore, defaultInstallId } = await import('../src/secrets/secret-store.js');
const { createAiServices } = await import('../src/routes/index.js');

const db = connect(loadConfig());
const { prisma, pool } = db;
// Windows Credential Manager is the real OS store; read once and cache for this
// run so concurrent slots never trip `readKey`'s hasKey reconciliation.
const rawSecretStore = createWindowsCredentialStore();
let cachedRead = null;
const secretStore = {
  ...rawSecretStore,
  read: (name) => (cachedRead ??= rawSecretStore.read(name)),
};
const installId = defaultInstallId();
const silent = { info: () => {}, error: () => {} };

// Canonical competency leaves only (no QA fixtures).
const TWK = ['TWK.NASIONALISME', 'TWK.INTEGRITAS', 'TWK.BELA_NEGARA', 'TWK.PILAR_NEGARA', 'TWK.BAHASA_NEGARA'];
const TIU = [
  'TIU.VERBAL.ANALOGI', 'TIU.VERBAL.SILOGISME', 'TIU.VERBAL.ANALITIS',
  'TIU.NUMERIK.BERHITUNG', 'TIU.NUMERIK.DERET', 'TIU.NUMERIK.PERBANDINGAN_KUANTITATIF',
  'TIU.NUMERIK.SOAL_CERITA',
  'TIU.FIGURAL.ANALOGI', 'TIU.FIGURAL.KETIDAKSAMAAN', 'TIU.FIGURAL.SERIAL',
];
const TKP = [
  'TKP.PELAYANAN_PUBLIK', 'TKP.JEJARING_KERJA', 'TKP.SOSIAL_BUDAYA',
  'TKP.TIK', 'TKP.PROFESIONALISME', 'TKP.ANTI_RADIKALISME',
];

const plan = [
  { test: 'TWK', competencyIds: TWK, count: 30, difficultyMix: { easy: 9, medium: 15, hard: 6 } },
  { test: 'TIU', competencyIds: TIU, count: 35, difficultyMix: { easy: 11, medium: 17, hard: 7 } },
  { test: 'TKP', competencyIds: TKP, count: 45, difficultyMix: { easy: 14, medium: 22, hard: 9 } },
];

const routing = await prisma.aiRouting.findUnique({ where: { id: 'default' } });
if (routing === null) throw new Error('ai_routing has no default route');
const provider = await prisma.provider.findUnique({ where: { id: routing.defaultProviderId } });
if (provider === null || provider.testedAt === null) throw new Error('Default provider is not tested');
console.log('Provider:', provider.baseUrl, 'model:', routing.defaultModel);

// Restore hasKey if a previous failed run reconciled it to 0 while the OS key still exists.
const ref = await prisma.secretRef.findUnique({ where: { providerId: provider.id } });
if (ref === null || (await secretStore.read(ref.storeEntryName)) === null) {
  throw new Error('The provider API key is missing from Windows Credential Manager.');
}
await prisma.secretRef.updateMany({
  where: { providerId: provider.id, hasKey: 0 },
  data: { hasKey: 1 },
});

const ai = createAiServices({
  prisma, pool, secretStore, installId, logger: silent,
});

const { resumed } = await ai.generation.inspectOnStart();
if (resumed.length > 0) console.log('Resumed leftover jobs:', resumed);

const existing = await prisma.generationJob.findMany({
  where: { status: { in: ['queued', 'running'] } },
  orderBy: { createdAt: 'asc' },
});
const results = [];
for (const item of plan) {
  const prior = existing.find((job) => {
    const ids = JSON.parse(job.competencyIdsJson ?? '[]');
    return ids.length === item.competencyIds.length && ids.every((id) => item.competencyIds.includes(id)) && job.count === item.count;
  });
  if (prior !== undefined) {
    console.log(`Resuming ${item.test}: ${item.count} soal (job ${prior.id})`);
    results.push({ ...item, jobId: prior.id });
  } else {
    console.log(`Queueing ${item.test}: ${item.count} soal...`);
    const { jobId } = await ai.generation.createJob(item);
    console.log(`  job ${jobId}`);
    results.push({ ...item, jobId });
  }
}

const deadline = Date.now() + 55 * 60 * 1000;
while (Date.now() < deadline) {
  let busy = false;
  for (const row of results) {
    row.report = await ai.generation.getReport(row.jobId);
    if (!['completed', 'failed', 'interrupted'].includes(row.report.status)) busy = true;
  }
  if (!busy) break;
  console.log('Status:', results.map((r) =>
    `${r.test}=${r.report.status}(${r.report.produced}/${r.count},created=${r.report.created},failed=${r.report.failed})`,
  ).join(' '));
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}

console.log('\nFinal reports:');
for (const row of results) {
  const r = row.report ?? await ai.generation.getReport(row.jobId);
  console.log(JSON.stringify({
    test: row.test, jobId: row.jobId, status: r.status, requested: r.requested,
    created: r.created, approved: r.approved, produced: r.produced,
    rejected: r.rejected, failed: r.failed, failureCategories: r.failureCategories,
  }));
}

await db.close();
