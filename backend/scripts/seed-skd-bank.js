/**
 * Seed the local development database with the authored SKD practice bank (operator recovery; never imported by the app).
 *
 * The questions live in `scripts/data/` (TWK/TIU authored as practice material, provenance `human_authored`). Each one
 * is written through the same path `POST /questions` uses — the validation run, a passing `validation_record`, stored
 * `active` and eligible — so the bank accepts only what the app would accept. Ids are derived from the content hash, so
 * a second run finds the same rows and writes nothing (idempotent); a row that fails validation aborts the whole run.
 *
 * It also gives the four built-in packages the configuration's counts: a full simulation of `counts.TWK/TIU/TKP`
 * questions and one subtest tryout per subtest. A package version is immutable, so a change writes a NEW version, pinned
 * to `skd-cpns-2026-provisional` at its current `configVersion` (PACKAGE_SPECIFICATION §2, §5).
 *
 * Run:  node scripts/seed-skd-bank.js          (dry run; prints what would be written)
 *       node scripts/seed-skd-bank.js --apply  (execute)
 */

import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { contentHash } from '../src/domain/question-validation.js';
import { insertQuestion } from '../src/repositories/question.js';
import { validateAndRecord } from '../src/repositories/question-validation.js';
import { TWK_QUESTIONS } from './data/skd-twk.mjs';
import { TIU_QUESTIONS } from './data/skd-tiu.mjs';
import { TKP_QUESTIONS } from './data/skd-tkp.mjs';

const EXPECTED = { host: '127.0.0.1', database: 'tryoutsim' };
const CONFIG_ID = 'skd-cpns-2026-provisional';
/** The taxonomy label a manual question is authored against (the same one `POST /questions` stores). */
const TAXONOMY_VERSION = 'CPNS-2026/1';
const BANK = [...TWK_QUESTIONS, ...TIU_QUESTIONS, ...TKP_QUESTIONS];

/**
 * The package each built-in id should carry, from the configuration's counts.
 * @param {{twkCount: number, tiuCount: number, tkpCount: number}} config
 * @returns {Record<string, {titleId: string, definition: object, pin: boolean}>}
 */
function packagePlan(config) {
  const { twkCount, tiuCount, tkpCount } = config;
  return {
    'pkg-tryout-skd-e2e': {
      titleId: 'Tryout SKD',
      pin: true,
      definition: { kind: 'full_simulation', itemCount: twkCount + tiuCount + tkpCount, repeatPolicy: 'avoid_answered' },
    },
    'pkg-tryout-twk-e2e': { titleId: 'Tryout TWK', pin: true, definition: { kind: 'subtest', test: 'TWK', itemCount: twkCount, repeatPolicy: 'avoid_answered' } },
    'pkg-tryout-tiu-e2e': { titleId: 'Tryout TIU', pin: true, definition: { kind: 'subtest', test: 'TIU', itemCount: tiuCount, repeatPolicy: 'avoid_answered' } },
    'pkg-tryout-tkp-e2e': { titleId: 'Tryout TKP', pin: true, definition: { kind: 'subtest', test: 'TKP', itemCount: tkpCount, repeatPolicy: 'avoid_answered' } },
    'pkg-latihan-twk-e2e': {
      titleId: 'Latihan TWK',
      pin: false,
      definition: { kind: 'subtest', test: 'TWK', itemCount: 10, repeatPolicy: 'allow_repeat' },
    },
    'pkg-latihan-tiu-e2e': {
      titleId: 'Latihan TIU',
      pin: false,
      definition: { kind: 'subtest', test: 'TIU', itemCount: 10, repeatPolicy: 'allow_repeat' },
    },
    'pkg-latihan-tkp-e2e': {
      titleId: 'Latihan TKP',
      pin: false,
      definition: { kind: 'subtest', test: 'TKP', itemCount: 10, repeatPolicy: 'allow_repeat' },
    },
  };
}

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
 * The stable id for one seeded question: derived from its content hash, so re-runs address the same row.
 * @param {string} hash
 * @returns {string}
 */
function seededId(hash) {
  return `q-practice-${hash.slice(0, 24)}`;
}

/**
 * The answer key a seeded question is stored with: the authored weights plus the server-owned fields `POST /questions`
 * adds (identity for V-06, the authoring `scoringVersion`, and `unansweredScore` — blank is never credit). The same
 * object is written and validated, as the route does, so the stored key is exactly the key that passed.
 * @param {object} question
 * @param {string} id
 * @param {number} scoringVersion
 */
function answerKeyFor(question, id, scoringVersion, weights) {
  if (question.test === 'TKP') return { ...question.answerKey, questionId: id, scoringVersion };
  // The data file writes a 5 for the keyed option as a placeholder; the config's TWK/TIU weight is the stored value.
  const weight = question.test === 'TWK' ? weights.twk : weights.tiu;
  return {
    optionScores: Object.fromEntries(Object.entries(question.answerKey.optionScores).map(([o, w]) => [o, w === 5 ? weight : 0])),
    unansweredScore: 0,
    maxScore: weight,
    questionId: id,
    scoringVersion,
  };
}

/**
 * Write one question and its passing validation record in its own transaction; idempotent by id.
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {object} question
 * @param {number} scoringVersion
 * @param {{twk: number, tiu: number}} weights the config's per-question maximum for TWK and TIU
 * @param {boolean} apply
 * @returns {Promise<'written' | 'present' | 'failed'>}
 */
async function seedQuestion(prisma, question, scoringVersion, weights, apply) {
  const hash = contentHash({ stem: question.stem, options: question.options, explanation: question.explanation });
  const id = seededId(hash);
  const existing = await prisma.question.findUnique({ where: { id }, select: { id: true } });
  if (existing !== null) return 'present';
  if (!apply) return 'written';

  const createdAt = new Date().toISOString();
  const answerKey = answerKeyFor(question, id, scoringVersion, { twk: config.twkWeight, tiu: config.tiuWeight });
  const provenance = { kind: 'human_authored', authoredAt: createdAt };
  try {
    return await prisma.$transaction(async (tx) => {
      // The repositories speak `pg` (`query()` resolving `{ rows }`); a Prisma client does not, so wrap it.
      const client = { query: async (sql, params = []) => ({ rows: await tx.$queryRawUnsafe(sql, ...params) }) };
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [hash]);
      await insertQuestion(client, {
        id,
        test: question.test,
        competencyId: question.competencyId,
        stimulus: '',
        stem: question.stem,
        optionsJson: question.options,
        answerKey,
        explanation: question.explanation,
        difficultyAiInitial: question.difficultyAiInitial,
        lifecycle: 'active',
        provenanceJson: JSON.stringify(provenance),
        contentHash: hash,
        taxonomyVersion: TAXONOMY_VERSION,
        createdAt,
      });
      const record = await validateAndRecord(client, {
        questionId: id, test: question.test, competencyId: question.competencyId, stem: question.stem,
        stimulus: '', options: question.options, answerKey, explanation: question.explanation,
        difficultyAiInitial: question.difficultyAiInitial, provenance, contentVersion: 1,
      });
      // Throwing rolls the row, its version and its record back: a refused question stores nothing (AUD-95).
      if (record.result !== 'pass') {
        const failed = record.layers.flatMap((layer) => layer.checks).filter((c) => !c.passed).map((c) => c.id);
        throw new Error(`Validation refused ${question.test} ${id}: ${failed.join(', ')}`);
      }
      await tx.question.update({ where: { id }, data: { answerKeyValidatedAt: createdAt } });
      return 'written';
    });
  } catch (error) {
    console.error(`FAILED ${question.test} ${question.competencyId}: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
}

/**
 * Give one built-in package the planned definition as a new version (or the first version when it has none).
 * @param {import('../generated/prisma/client.ts').PrismaClient} prisma
 * @param {string} packageId
 * @param {{titleId: string, definition: object, pin: boolean}} plan
 * @param {{id: string, configVersion: number}} config
 * @returns {Promise<string>}
 */
async function seedPackage(prisma, packageId, plan, config) {
  const latest = await prisma.packageVersion.findFirst({ where: { packageId }, orderBy: { version: 'desc' } });
  const definitionJson = JSON.stringify(plan.definition);
  if (latest !== null && latest.definitionJson === definitionJson && latest.titleId === plan.titleId) return `current v${latest.version}`;
  const version = (latest?.version ?? 0) + 1;
  await prisma.package.create({ data: { id: packageId, mode: 'tryout', source: 'builtin', retiredAt: null } }).catch((error) => {
    if (error?.code !== 'P2002') throw error;
  });
  await prisma.packageVersion.create({
    data: {
      packageId, version, titleId: plan.titleId, definitionJson, createdAt: new Date().toISOString(),
      examConfigId: plan.pin ? config.id : null, examConfigVersion: plan.pin ? config.configVersion : null,
    },
  });
  return `new v${version}`;
}

const apply = process.argv.includes('--apply');
const runtime = loadConfig();
assertLocal(runtime);
const db = connect(runtime);
try {
  const prisma = db.prisma;
  const config = await prisma.examConfig.findUnique({ where: { id: CONFIG_ID } });
  if (config === null) throw new Error(`${CONFIG_ID} does not exist; run scripts/rebuild-config.js first.`);
  // A key carries the version its weights were authored against: the config the bank's questions are scored under.
  const scoringVersion = config.scoringVersion;

  const results = { written: 0, present: 0, failed: 0 };
  for (const question of BANK) results[await seedQuestion(prisma, question, scoringVersion, { twk: config.twkWeight, tiu: config.tiuWeight }, apply)] += 1;
  console.log('QUESTIONS', JSON.stringify({ bank: BANK.length, scoringVersion, ...results }));
  if (results.failed > 0) throw new Error(`${results.failed} question(s) failed validation; packages were not touched.`);

  const plan = packagePlan(config);
  const packages = {};
  for (const [packageId, spec] of Object.entries(plan)) {
    packages[packageId] = apply ? await seedPackage(prisma, packageId, spec, config) : 'dry run';
  }
  console.log('PACKAGES', JSON.stringify(packages));
  console.log(apply ? 'applied' : 'dry run, nothing was written; pass --apply to execute');
} finally {
  await db.close();
}
