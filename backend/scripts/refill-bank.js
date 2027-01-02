/**
 * Refill the local development question bank through the app's AI generation (operator script; never imported by the app).
 *
 * It reads the eligible stock per test from the same predicate a session uses, and asks `POST /generation-jobs` for the
 * deficit, one small job at a time, paced so the provider's per-minute quota is respected. The app validates every
 * candidate before storing it (AUD-95): a refused candidate is counted and reported, never forced in.
 *
 * Pacing: each job's request(s) reach the provider, so the script waits `1200 / REQUESTS_PER_MINUTE` seconds between
 * jobs (default 20 requests a minute = one request every 3 s). A job that ends `failed` with the provider's rate limit
 * is retried after a pause and is not counted as a quality failure.
 *
 * Run:  node scripts/refill-bank.js [--apply] [--twk=150 --tiu=175 --tkp=225] [--rpm=20] [--batch=5]
 * Without `--apply` it only prints the stock, the targets and the jobs it would submit.
 */

import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';

/** Default stock each subtest needs inside one SKD simulation (30/35/45), times a few parallel tryouts. */
const TARGETS = { TWK: 150, TIU: 175, TKP: 225 };
const REQUESTS_PER_MINUTE = 20;
const JOB_SIZE = 2;
/** How many times one job is re-submitted after a rate-limit failure before the run stops. */
const MAX_RATE_LIMIT_RETRIES = 5;

/** Read the CLI flags; anything malformed stops the run before it writes. */
function parseArgs(argv) {
  const flag = (name, fallback) => {
    const raw = argv.find((arg) => arg.startsWith(`--${name}=`));
    if (raw === undefined) return fallback;
    const value = Number(raw.slice(name.length + 3));
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`--${name} must be a positive integer.`);
    return value;
  };
  return {
    apply: argv.includes('--apply'),
    targets: { TWK: flag('twk', TARGETS.TWK), TIU: flag('tiu', TARGETS.TIU), TKP: flag('tkp', TARGETS.TKP) },
    rpm: flag('rpm', REQUESTS_PER_MINUTE),
    batch: flag('batch', JOB_SIZE),
  };
}

/**
 * The leaf competencies a test may draw from, from the seeded taxonomy: master data, not the leftovers a test run may
 * have left behind. Only the alpha-numeric ids with an all-caps path are taxonomy leaves (`TWK.PILAR_NEGARA`,
 * `TIU.NUMERIK.DERET`); a fixture competency (`TWK.d2s<digits>`) is never a prompt source.
 * @param {import('../src/generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} test
 * @returns {Promise<string[]>}
 */
async function leavesOf(prisma, test) {
  const rows = await prisma.competency.findMany({ where: { test }, include: { _count: { select: { children: true } } } });
  return rows
    .filter((row) => row._count.children === 0)
    .map((row) => row.id)
    .filter((id) => /^[A-Z_]+(\.[A-Z_]+)+$/.test(id));
}

/** Eligible stock per test — `active` and `dynamicEligible`, the session predicate (PACKAGE_SPECIFICATION §4.1). */
async function stock(prisma) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT test, count(*)::int AS n FROM "question" WHERE lifecycle = 'active' AND "dynamicEligible" = 1 GROUP BY test`,
  );
  return Object.fromEntries(Object.entries(TARGETS).map(([test]) => [test, rows.find((r) => r.test === test)?.n ?? 0]));
}

/** Wait between provider requests: the quota is per minute, and a whole bank is hundreds of requests. */
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const args = parseArgs(process.argv.slice(2));
const db = connect(loadConfig());
const base = process.env.TRYOUTSIM_API ?? 'http://127.0.0.1:4317/api/v1';

/** One JSON call to the running backend. */
async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tryoutsim-client': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json?.error ?? {})}`);
  return json.data;
}

/** Run one job to a terminal state and return its report. */
async function runJob(request) {
  const { jobId } = await call('POST', '/generation-jobs', request);
  for (let i = 0; i < 120; i += 1) {
    await sleep(3000);
    const report = await call('GET', `/generation-jobs/${jobId}`);
    if (!['queued', 'running'].includes(report.status)) return report;
  }
  throw new Error(`job ${jobId} did not finish within 6 minutes.`);
}

try {
  const prisma = db.prisma;
  const leaves = { TWK: await leavesOf(prisma, 'TWK'), TIU: await leavesOf(prisma, 'TIU'), TKP: await leavesOf(prisma, 'TKP') };
  const paceMs = Math.ceil(60_000 / args.rpm);
  const summary = {};

  for (const [test, target] of Object.entries(args.targets)) {
    let have = (await stock(prisma))[test];
    const started = have;
    let created = 0;
    let rejected = 0;
    let unparsed = 0;
    let limited = 0;
    let emptyJobs = 0;
    console.log(`${test}: stock ${have}, target ${target}`);
    // Round-robin over the test's competencies so a refill is spread, not stacked on one leaf.
    let next = 0;
    while (have < target) {
      const count = Math.min(args.batch, target - have);
      // One competency per job: the prompt grounds a question in one leaf's goal.
      const competencyIds = [leaves[test][next % leaves[test].length]];
      next += 1;
      const request = { competencyIds, count, difficulty: 'medium' };
      if (!args.apply) {
        console.log(`would request ${count} ${test} for ${competencyIds[0]}`);
        have = target;
        break;
      }
      let report;
      for (let attempt = 0; ; attempt += 1) {
        await sleep(paceMs);
        try {
          report = await runJob(request);
        } catch (error) {
          // Only an immediate refusal says "rate limit" in its message; every other cause is reported.
          const limitedNow = /rate limit/i.test(error instanceof Error ? error.message : '');
          if (!limitedNow || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
          limited += 1;
          console.log(`${test}: rate limited, waiting 60 s`);
          await sleep(60_000);
          continue;
        }
        const categories = Object.keys(report.failureCategories ?? {});
        if (report.status === 'failed' && (categories.includes('rate_limit') || categories.length === 0 && /rate limit|429/i.test(JSON.stringify(report.batches)))) {
          if (attempt >= MAX_RATE_LIMIT_RETRIES) throw new Error(`${test}: rate limit persists after ${attempt} waits.`);
          limited += 1;
          console.log(`${test}: rate limited, waiting 60 s`);
          await sleep(60_000);
          continue;
        }
        break;
      }
      created += report.created;
      rejected += report.rejected;
      unparsed += report.unparsed;
      // A job that stores nothing three runs in a row means the provider can no longer answer this competency: stop
      // rather than burn the quota on repeat requests (the scorer sees what it stored, nothing else).
      emptyJobs = report.created === 0 ? emptyJobs + 1 : 0;
      if (emptyJobs >= 3) throw new Error(`${test}: three consecutive jobs stored nothing; stopping.`);
      have = (await stock(prisma))[test];
      console.log(`${test}: job ${report.jobId} ${report.status} created ${report.created}/${report.requested}, rejected ${report.rejected}, unparsed ${report.unparsed}; stock ${have}/${target}`);
    }
    summary[test] = { started, now: have, created, rejected, unparsed, limited };
  }
  console.log('SUMMARY', JSON.stringify(summary));
} finally {
  await db.close();
}
