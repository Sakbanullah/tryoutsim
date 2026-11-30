/**
 * Contract checks for `POST /exam-configs` (API_ENDPOINTS §2, FR-E5): what the request shape must be, and that a
 * provisional config built from the documented defaults satisfies the database constraints and the pre-flight rules
 * before any route is written. Read-only: no database, no HTTP.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { regulatoryFailures, thresholdFailures } from '../src/domain/preflight.js';
import { evaluateApproval } from '../src/domain/approval.js';
import { toThresholdSet } from '../src/domain/exam-config.js';
import { evaluateThresholds } from '../src/domain/scoring.js';

/** The documented shipped defaults (CPNS_2026_REGULATIONS §4.4), as the create route would receive them. */
const DEFAULT_CONFIG = Object.freeze({
  examYear: 2026,
  pathway: 'CPNS',
  state: 'provisional',
  dataProvenance: 'seed',
  counts: { twk: 30, tiu: 35, tkp: 45 },
  weights: { twk: 5, tiu: 5, tkpMin: 1, tkpMax: 5 },
  maxScore: 550,
  scoringVersion: 1,
  durationMinutes: null,
  thresholds: { mode: 'none' },
  basisRefs: [
    {
      document: 'Peraturan Menteri PANRB', number: '6/2024', tier: 'VERIFIED-CURRENT',
      pathway: 'CPNS', examYear: 2026, scope: 'Pasal 30 — seleksi kompetensi dasar CPNS',
      sourceUrl: 'https://peraturan.bpk.go.id/Details/294203/permen-panrb-no-6-tahun-2024',
    },
    {
      document: 'Keputusan Menteri PANRB', number: '321/2024', tier: 'HISTORICAL',
      pathway: 'CPNS', examYear: 2024, scope: 'SKD CPNS — counts, weights, maximum',
      sourceUrl: 'https://data-jdih.menpan.go.id/dokumen/2024kepmenpanrb321.pdf',
    },
  ],
});

test('the documented defaults satisfy every exam_config CHECK constraint', () => {
  const c = DEFAULT_CONFIG;
  const itemCount = c.counts.twk + c.counts.tiu + c.counts.tkp;
  assert.equal(itemCount, 110, 'itemCount is the sum of the three subtest counts (30 + 35 + 45)');
  assert.ok([0, 5].includes(c.weights.twk), 'twkWeight ∈ {0, 5}');
  assert.ok([0, 5].includes(c.weights.tiu), 'tiuWeight ∈ {0, 5}');
  assert.ok(c.weights.tkpMin >= 1 && c.weights.tkpMin <= c.weights.tkpMax && c.weights.tkpMax <= 5, 'tkp 1..5');
  assert.ok(c.durationMinutes === null || c.durationMinutes > 0, 'durationMinutes is null or positive');
  assert.ok(c.maxScore > 0 && c.scoringVersion > 0, 'maxScore and scoringVersion are positive');
  assert.ok(['official_verified', 'historical', 'provisional'].includes(c.state));
  assert.equal(c.pathway, 'CPNS', 'the pathway CHECK accepts only CPNS');
  assert.ok(['seed', 'legacy'].includes(c.dataProvenance));
});

test('the documented maximum 550 equals counts × weights', () => {
  // 30 × 5 (TWK) + 35 × 5 (TIU) + 45 × 5 (TKP) — the figure CPNS_2026_REGULATIONS §4.4 carries.
  assert.equal(DEFAULT_CONFIG.counts.twk * DEFAULT_CONFIG.weights.twk, 150);
  assert.equal(DEFAULT_CONFIG.counts.tiu * DEFAULT_CONFIG.weights.tiu, 175);
  assert.equal(DEFAULT_CONFIG.counts.tkp * DEFAULT_CONFIG.weights.tkpMax, 225);
  assert.equal(150 + 175 + 225, DEFAULT_CONFIG.maxScore, 'the three subtest maxima add to 550');
});

test('the basis passes PF-12: no authority tier, so no pathway or year mismatch', () => {
  // PF-12 only inspects VERIFIED-2026 refs; a provisional config has none of that tier (no CPNS-2026 instrument).
  assert.equal(regulatoryFailures(DEFAULT_CONFIG.basisRefs, { pathway: 'CPNS', examYear: 2026 }).length, 0);
  assert.equal(regulatoryFailures(DEFAULT_CONFIG.basisRefs, { pathway: 'CPNS', examYear: 2024 }).length, 0, 'a HISTORICAL ref is not an authority');
});

test('carrying no thresholds is always valid (PF-09) and yields no verdict', () => {
  assert.deepEqual(thresholdFailures(null, {}, { thresholdBasisIsAuthority: false, state: 'provisional' }), []);
  assert.deepEqual(thresholdFailures({ mode: 'none' }, {}, { thresholdBasisIsAuthority: false, state: 'provisional' }), []);
  assert.deepEqual(toThresholdSet(null), { mode: 'none' }, 'a missing thresholds row reads as mode none');
});

test('mode none: scores are computed, the verdict is withheld without an approval code', () => {
  const total = { earned: 300, possible: 550 };
  const byTest = { TWK: { earned: 80 }, TIU: { earned: 90 }, TKP: { earned: 130 } };
  assert.deepEqual(evaluateThresholds(total, byTest, { mode: 'none' }, { state: 'provisional' }), { mode: 'none' });
  const outcome = evaluateApproval({
    thresholds: { mode: 'none' },
    approval: null,
    frozen: { configId: 'c', configVersion: 1, scoringVersion: 1, regulatoryBasisHash: 'h' },
    live: { configId: 'c', configVersion: 1, scoringVersion: 1, regulatoryBasisHash: 'h' },
    thresholdsForDiff: { approved: null, current: null },
  });
  assert.equal(outcome.verdictAllowed, false, 'no threshold set means no pass/fail verdict');
  assert.equal(outcome.withheld, null, 'nothing is withheld: there was never a verdict to withhold');
  assert.equal(outcome.approval, null);
});
