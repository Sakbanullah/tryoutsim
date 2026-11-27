/**
 * Re-pin the built-in packages to the approved provisional exam configuration (operator recovery, local DB only).
 *
 * A package version's pin decides the config a session binds (order 1 of `resolveConfig`). The four built-in packages
 * still pin a config that no longer exists, so their sessions fell back to whatever config the resolver ranked
 * highest. Published versions are immutable (QUESTION_SPECIFICATION / PACKAGE_SPECIFICATION versioning): the fix is a
 * NEW version per package that carries the same definition and title, pinned to `skd-cpns-2026-provisional` at its
 * current `configVersion`. The old versions stay untouched; `findPackage` returns the newest, so the new one is what a
 * session binds.
 *
 * No domain function creates a package version in this repository yet (there is no `POST /packages/:id/versions`
 * handler), so this one-off script writes the version row through Prisma. It is a maintenance script, not the
 * authoring feature that still has to be built.
 *
 * Run:  node scripts/repin-builtin-packages.js          (dry run; prints every row it would write)
 *       node scripts/repin-builtin-packages.js --apply  (execute, one transaction)
 */

import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';

const EXPECTED = { host: '127.0.0.1', database: 'tryoutsim' };
const BUILTIN = ['pkg-tryout-skd-e2e', 'pkg-latihan-twk-e2e', 'pkg-latihan-tiu-e2e', 'pkg-latihan-tkp-e2e'];
const CONFIG_ID = 'skd-cpns-2026-provisional';

/**
 * Refuse anything but the local development database.
 * @param {{databaseUrl: string}} config
 */
function assertLocal(config) {
  const url = new URL(config.databaseUrl);
  if (url.hostname !== EXPECTED.host || url.pathname.slice(1) !== EXPECTED.database) {
    throw new Error(`Refusing to run outside ${EXPECTED.host}/${EXPECTED.database}.`);
  }
  if ((process.env.NODE_ENV ?? '').toLowerCase() === 'production') throw new Error('Refusing to run with NODE_ENV=production.');
}

/**
 * The current version row of each built-in package.
 * @param {any} prisma
 * @param {string} id
 */
async function currentVersion(prisma, id) {
  const rows = await prisma.packageVersion.findMany({ where: { packageId: id }, orderBy: { version: 'desc' } });
  return rows[0] ?? null;
}

const db = connect(loadConfig());
try {
  assertLocal(loadConfig());
  const prisma = db.prisma;
  const config = await prisma.examConfig.findUnique({ where: { id: CONFIG_ID } });
  if (config === null) throw new Error(`${CONFIG_ID} does not exist.`);
  if (config.state !== 'provisional' || config.pathway !== 'CPNS' || config.dataProvenance !== 'seed') {
    throw new Error(`${CONFIG_ID} is ${config.state}/${config.pathway}/${config.dataProvenance}: not a provisional CPNS seed config.`);
  }

  /** @type {{packageId: string, from: number, to: number, definitionJson: string, titleId: string}[]} */
  const planned = [];
  for (const id of BUILTIN) {
    const latest = await currentVersion(prisma, id);
    if (latest === null) throw new Error(`${id} has no version.`);
    if (latest.examConfigId === CONFIG_ID && latest.examConfigVersion === config.configVersion) {
      console.log(`${id}: already pinned at version ${latest.version} (nothing to write)`);
      continue;
    }
    planned.push({ packageId: id, from: latest.version, to: latest.version + 1, definitionJson: latest.definitionJson, titleId: latest.titleId });
  }
  console.log('PLAN', JSON.stringify({ config: { id: config.id, configVersion: config.configVersion }, writes: planned.map((p) => `${p.packageId} v${p.from} -> v${p.to}`) }, null, 1));

  if (!process.argv.includes('--apply')) {
    console.log('dry run, nothing was written; pass --apply to execute');
  } else if (planned.length > 0) {
    await prisma.$transaction(async (tx) => {
      // The pin must name the config version that is current when the version is written, read under a lock so a
      // concurrent change cannot make the pin stale by the time it commits.
      const [locked] = await tx.$queryRawUnsafe('SELECT "configVersion" FROM "exam_config" WHERE "id" = $1 FOR UPDATE', CONFIG_ID);
      for (const p of planned) {
        if (locked.configVersion !== config.configVersion) throw new Error(`${CONFIG_ID} moved to configVersion ${locked.configVersion}; re-run.`);
        await tx.packageVersion.create({
          data: {
            packageId: p.packageId, version: p.to, definitionJson: p.definitionJson, titleId: p.titleId,
            createdAt: new Date().toISOString(), examConfigId: CONFIG_ID, examConfigVersion: config.configVersion,
          },
        });
      }
    });
    console.log('WROTE', JSON.stringify(planned.map((p) => ({ packageId: p.packageId, version: p.to }))));
  }
} finally {
  await db.close();
}
