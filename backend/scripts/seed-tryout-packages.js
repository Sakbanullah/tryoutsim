/**
 * Give the local development database several SKD tryout packages (operator script; never imported by the app).
 *
 * Each `full_simulation` package is one complete SKD set — the configuration's `counts` (30 TWK + 35 TIU + 45 TKP) —
 * and every session assembled from it draws those counts from the live bank (PACKAGE_SPECIFICATION §2, session
 * planning). The per-set variants (`-sN`) exist so a learner can take set 2 after set 1 without the roster repeating
 * the same unseen questions whatever order they are taken in; the roster itself still follows the bank's availability.
 * Each package also gets one tryout per subtest (`-twk`, `-tiu`, `-tkp`) at the configuration's per-subtest count.
 *
 * Versions are immutable: a package whose current version already carries the planned definition is left alone, and a
 * changed one gets a new version pinned to `skd-cpns-2026-provisional` at its current `configVersion`.
 *
 * Run:  node scripts/seed-tryout-packages.js [--apply] [--sets=5]
 */

import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';

const CONFIG_ID = 'skd-cpns-2026-provisional';
const EXPECTED = { host: '127.0.0.1', database: 'tryoutsim' };

/** The packages to ensure, from the configuration's counts. Set 1 keeps the plain built-in id. */
function plan(config, sets) {
  const { twkCount, tiuCount, tkpCount } = config;
  const full = twkCount + tiuCount + tkpCount;
  /** @type {{packageId: string, titleId: string, definition: object}[]} */
  const entries = [];
  for (let n = 1; n <= sets; n += 1) {
    const suffix = n === 1 ? '' : `-s${n}`;
    entries.push({
      packageId: `pkg-tryout-skd${suffix}`,
      titleId: n === 1 ? 'Tryout SKD' : `Tryout SKD — Set ${n}`,
      definition: { kind: 'full_simulation', itemCount: full, repeatPolicy: 'avoid_answered' },
      seedTitleId: n === 1 ? 'Tryout SKD — data uji E2E' : null,
    });
    for (const [test, count] of [['TWK', twkCount], ['TIU', tiuCount], ['TKP', tkpCount]]) {
      entries.push({
        packageId: `pkg-tryout-${test.toLowerCase()}${suffix}`,
        titleId: n === 1 ? `Tryout ${test}` : `Tryout ${test} — Set ${n}`,
        definition: { kind: 'subtest', test, itemCount: count, repeatPolicy: 'avoid_answered' },
      });
    }
  }
  return entries;
}

/**
 * A built-in id already on record (its title and mode stay); a new set is a new built-in package row.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {{packageId: string, titleId: string}} entry
 */
async function ensurePackageRow(prisma, entry) {
  const existing = await prisma.package.findUnique({ where: { id: entry.packageId } });
  if (existing !== null) {
    if (existing.source !== 'builtin' || existing.mode !== 'tryout') {
      throw new Error(`${entry.packageId} exists as ${existing.mode}/${existing.source}; not a built-in tryout.`);
    }
    return;
  }
  await prisma.package.create({ data: { id: entry.packageId, mode: 'tryout', source: 'builtin', retiredAt: null } });
}

/** Refuse anything but the local development database (the same check the other operator scripts use). */
function assertLocal(config) {
  const url = new URL(config.databaseUrl);
  if (url.hostname !== EXPECTED.host || url.pathname.slice(1) !== EXPECTED.database) {
    throw new Error(`Refusing to run outside ${EXPECTED.host}/${EXPECTED.database}.`);
  }
  if ((process.env.NODE_ENV ?? '').toLowerCase() === 'production') throw new Error('Refusing to run with NODE_ENV=production.');
}

/** `--sets=N`, default 5. */
function setCount(argv) {
  const raw = argv.find((arg) => arg.startsWith('--sets='));
  if (raw === undefined) return 5;
  const value = Number(raw.slice('--sets='.length));
  if (!Number.isInteger(value) || value < 1 || value > 10) throw new Error('--sets must be an integer between 1 and 10.');
  return value;
}

const apply = process.argv.includes('--apply');
const runtime = loadConfig();
assertLocal(runtime);
const db = connect(runtime);
try {
  const prisma = db.prisma;
  const config = await prisma.examConfig.findUnique({ where: { id: CONFIG_ID } });
  if (config === null) throw new Error(`${CONFIG_ID} does not exist; run scripts/rebuild-config.js first.`);

  const results = {};
  for (const entry of plan(config, setCount(process.argv.slice(2)))) {
    const latest = await prisma.packageVersion.findFirst({ where: { packageId: entry.packageId }, orderBy: { version: 'desc' } });
    const current = latest !== null && latest.definitionJson === JSON.stringify(entry.definition) && latest.examConfigId === CONFIG_ID && latest.examConfigVersion === config.configVersion;
    if (current) { results[entry.packageId] = `current v${latest.version}`; continue; }
    results[entry.packageId] = latest === null ? 'new v1' : `new v${latest.version + 1}`;
    if (!apply) continue;
    await ensurePackageRow(prisma, entry);
    await prisma.packageVersion.create({
      data: {
        packageId: entry.packageId,
        version: (latest?.version ?? 0) + 1,
        // The plain built-in id keeps the title it shipped with; a new set takes its own.
        titleId: latest !== null && entry.seedTitleId ? latest.titleId : entry.titleId,
        definitionJson: JSON.stringify(entry.definition),
        createdAt: new Date().toISOString(),
        examConfigId: CONFIG_ID,
        examConfigVersion: config.configVersion,
      },
    });
  }
  console.log('PACKAGES', JSON.stringify(results));
  console.log(apply ? 'applied' : 'dry run, nothing was written; pass --apply to execute');
} finally {
  await db.close();
}
