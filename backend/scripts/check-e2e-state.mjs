/**
 * Read-only E2E sanity check for the seeded state: the provisional config, its approval and bank stock.
 * Operator tool, never imported by the app.
 */
import { connect } from '../src/db/client.js';
import { loadConfig } from '../src/config.js';
const db = connect(loadConfig());
const p = db.prisma;
const cfg = await p.examConfig.findUnique({ where: { id: 'skd-cpns-2026-provisional' } });
console.log('config:', cfg ? `${cfg.state} provenance=${cfg.dataProvenance} v${cfg.configVersion}` : 'MISSING');
if (cfg) {
  const approval = await p.provisionalApproval.findFirst({ orderBy: { configVersion: 'desc' } });
  console.log('approval:', approval ? `v${approval.configVersion} by ${approval.approvedBy}` : 'NONE');
}
const stock = await p.$queryRawUnsafe(
  `SELECT "test", count(*)::int AS n,
          count(*) FILTER (WHERE lifecycle = 'active' AND "dynamicEligible" = 1)::int AS eligible
   FROM "question" GROUP BY 1`,
);
console.log('stock:', JSON.stringify(stock));
await db.close();
