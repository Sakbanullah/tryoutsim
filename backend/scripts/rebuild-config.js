/**
 * Record the approved provisional CPNS configuration on the local development database (no schema change).
 *
 * One-off operator recovery for a development database whose `exam_config` rows are all disposable test fixtures.
 * It goes through the same functions the routes call (`createExamConfig`, `approveConfig`) — never a direct INSERT —
 * so the version, the basis-ref hash and the approval's four bound values are derived exactly as for any other config.
 * The payload is the one the Product Owner approved (backend/test/exam-config-create.test.js, `PAYLOAD`).
 *
 * Run:  DATABASE_URL_APP=<tryoutsim_app on this machine> node scripts/rebuild-config.js
 */

import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
import { ACKNOWLEDGEMENT_WARNINGS } from '../src/domain/exam-config.js';
import { approveConfig, createExamConfig, getExamConfig } from '../src/repositories/exam-config.js';

/** The documented provisional configuration: counts 30/35/45, weights 5/0 and 1–5, maximum 550, no claimed duration. */
const PAYLOAD = Object.freeze({
  id: 'skd-cpns-2026-provisional',
  examYear: 2026,
  state: 'provisional',
  durationMinutes: null,
  counts: { twk: 30, tiu: 35, tkp: 45 },
  weights: { twk: 5, tiu: 5, tkpMin: 1, tkpMax: 5 },
  maxScore: 550,
  scoringVersion: 1,
  thresholds: { mode: 'none' },
  basisRefs: [
    {
      document: 'Peraturan Menteri PANRB', number: '6/2024', tier: 'VERIFIED-CURRENT', pathway: 'CPNS', examYear: 2026,
      scope: 'Pasal 30 — seleksi kompetensi dasar CPNS',
      sourceUrl: 'https://peraturan.bpk.go.id/Details/294203/permen-panrb-no-6-tahun-2024',
    },
    {
      document: 'Keputusan Menteri PANRB', number: '321/2024', tier: 'HISTORICAL', pathway: 'CPNS', examYear: 2024,
      scope: 'SKD CPNS — counts, weights, maximum',
      sourceUrl: 'https://data-jdih.menpan.go.id/dokumen/2024kepmenpanrb321.pdf',
    },
  ],
  notice: 'KONFIGURASI SEMENTARA — BELUM TERVERIFIKASI UNTUK CPNS 2026. Jumlah dan bobot soal mengacu pada Kepmen PANRB 321/2024 (historis). Ambang batas dan durasi ujian belum ditetapkan.',
  acknowledgedWarnings: ACKNOWLEDGEMENT_WARNINGS.map((w) => w.id),
});

/** The documented payload, so the repair can be reproduced (or run by hand) with the same values. */
export const APPROVED_PAYLOAD = PAYLOAD;

/**
 * Refuse to run against anything but the local development database.
 * @param {{databaseUrl: string}} config
 */
function assertLocalDatabase(config) {
  const url = new URL(config.databaseUrl);
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname.slice(1) === 'tryoutsim';
  if (!local) throw new Error(`Refusing to run: ${url.hostname}/${url.pathname.slice(1)}; expected the local tryoutsim database.`);
}

async function main() {
  const config = loadConfig();
  assertLocalDatabase(config);
  const db = connect(config);
  try {
    const prisma = db.prisma;
    // The approval binds the four values it saw; approve the config as it is when the id is already taken.
    const existing = await prisma.examConfig.findUnique({ where: { id: PAYLOAD.id } });
    if (existing === null) await createExamConfig(prisma, PAYLOAD, new Date().toISOString());
    const created = await prisma.examConfig.findUnique({ where: { id: PAYLOAD.id } });
    const { approval } = await approveConfig(
      prisma,
      PAYLOAD.id,
      { configId: PAYLOAD.id, acknowledgedWarnings: PAYLOAD.acknowledgedWarnings },
      new Date().toISOString(),
    );
    const config_ = await getExamConfig(prisma, PAYLOAD.id);
    console.log(JSON.stringify({
      config: {
        id: created?.id,
        state: created?.state,
        configVersion: created?.configVersion,
        counts: [created?.twkCount, created?.tiuCount, created?.tkpCount],
        weights: [created?.twkWeight, created?.tiuWeight, created?.tkpWeightMin, created?.tkpWeightMax],
        maxScore: created?.maxScore,
        durationMinutes: created?.durationMinutes,
        regulatoryBasisHash: created?.regulatoryBasisHash,
      },
      approval: { approvedBy: approval?.approvedBy, configVersion: approval?.configVersion },
      readBack: { id: config_.id, thresholds: config_.thresholds?.mode ?? null },
    }, null, 2));
  } finally {
    await db.close();
  }
}

await main();
