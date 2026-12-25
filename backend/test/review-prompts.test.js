/**
 * Prompt v3 and reviewer v1: difficulty anchors, regeneration context, and the
 * two-call separation that keeps the solver blind to the answer.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUESTION_PROMPT as QUESTION_V2, buildQuestionMessages as buildV2 } from '../src/prompts/question.v2.js';
import { QUESTION_PROMPT, buildQuestionMessages } from '../src/prompts/question.v3.js';
import { QUESTION_PROMPT as QUESTION_V4, buildQuestionMessages as buildV4 } from '../src/prompts/question.v4.js';
import { QUESTION_PROMPT as QUESTION_V5, buildQuestionMessages as buildV5 } from '../src/prompts/question.v5.js';
import { QUESTION_PROMPT as QUESTION_V6, buildQuestionMessages as buildV6 } from '../src/prompts/question.v6.js';
import {
  REVIEWER_PROMPT,
  buildAuditMessages,
  buildSolverMessages,
} from '../src/prompts/reviewer.v1.js';

const candidate = {
  stem: 'Sebuah kotak berisi 12 bola. Berapa banyak bola jika ditambah 3?',
  options: [
    { key: 'A', text: '15', score: 5, reason: 'kunci' },
    { key: 'B', text: '9' },
    { key: 'C', text: '12' },
    { key: 'D', text: '14' },
    { key: 'E', text: '16' },
  ],
  stemAsset: { kind: 'svg', markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>', alt: 'kotak' },
  answerKey: { optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, unansweredScore: 0, maxScore: 5 },
  explanation: '15 karena 12 + 3.',
  difficultyAiInitial: 'hard',
  agent: 'A',
  generator: 'generator-a',
  modelId: 'provider/model-secret',
  provenance: { kind: 'ai_generated' },
};

const solver = {
  selectedOption: 'A',
  tkpRanking: null,
  reasoning: '12 + 3 = 15.',
  k1: { score: 0, reason: 'satu operasi' },
  k2: { score: 0, reason: 'langsung' },
  k3: { score: 1, reason: 'pengecoh dekat' },
};

const competency = { id: 'c1', label: 'Aritmetika', goal: 'Menghitung penjumlahan dasar', test: 'TIU' };

test('question prompt v3 is a new version; v2 is unchanged', () => {
  assert.equal(QUESTION_PROMPT.id, 'question.twk_2026');
  assert.equal(QUESTION_PROMPT.version, '3');
  assert.equal(QUESTION_V2.version, '2');
});

test('question prompt v4 requires optionRationale and a structured visualSpec', () => {
  assert.equal(QUESTION_V4.id, 'question.twk_2026');
  assert.equal(QUESTION_V4.version, '4');
  const user = buildV4({
    count: 1, test: 'TIU', label: 'Aritmetika', goal: 'Goal', difficulty: 'medium',
  })[1].content;
  assert.match(user, /optionRationale/);
  assert.match(user, /TIDAK menulis "explanation"/);
  assert.match(user, /visualSpec/);
  assert.match(user, /shape_sequence/);
  assert.match(user, /circle_empty/);
  assert.match(user, /JANGAN menulis SVG/);
});

test('question prompt v5 requires optionRationale for TKP together with key justifications', () => {
  assert.equal(QUESTION_V5.id, 'question.twk_2026');
  assert.equal(QUESTION_V5.version, '5');
  const user = buildV5({
    count: 1, test: 'TKP', label: 'Pelayanan publik', goal: 'Goal', difficulty: 'medium',
  })[1].content;
  assert.match(user, /wajib ada pada SETIAP soal/);
  assert.match(user, /answerKey\.optionJustifications/);
  assert.match(user, /kalimat yang sama/);
  assert.match(user, /Jangan menulis huruf opsi/);
});

test('question prompt v6 stops asking for TKP key justifications', () => {
  assert.equal(QUESTION_V6.id, 'question.twk_2026');
  assert.equal(QUESTION_V6.version, '6');
  const user = buildV6({
    count: 1, test: 'TKP', label: 'Pelayanan publik', goal: 'Goal', difficulty: 'medium',
  })[1].content;
  assert.match(user, /JANGAN menulis "optionJustifications"/);
  assert.match(user, /server menyalinnya ke kunci/);
  assert.match(user, /tanpa "optionJustifications"/);
});

test('question prompt v3 carries the K1/K2/K3 rubric anchors, bands and SVG contract', () => {
  const user = buildQuestionMessages({
    count: 1, test: 'TIU', label: 'Aritmetika', goal: 'Goal', difficulty: 'medium',
  })[1].content;
  for (const anchor of [
    'K1 langkah', 'K2 transformasi', 'K3 distraktor', "K3' opsi",
    'Total 0-2 = mudah', '3-4 = sedang', '5-6 = susah',
    'berada pada label', 'Jangan menaikkan kesulitan',
  ]) assert.match(user, new RegExp(anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(user, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(user, /viewBox/);
  assert.match(user, /Jika mode JSON tidak tersedia/);
});

test('question prompt v3 regeneration sees rejection issues and the previous candidate', () => {
  const previous = {
    stem: 'SOAL-LAMA-YANG-HARUS-DIGANTI',
    options: [{ key: 'A', text: '1' }],
    answerKey: { optionScores: { A: 5 } },
    explanation: 'lama',
  };
  const user = buildQuestionMessages({
    count: 1,
    test: 'TIU',
    label: 'Aritmetika',
    goal: 'Goal',
    difficulty: 'easy',
    feedback: ['kesulitan tidak sesuai', { category: 'ambiguity', detail: 'dua opsi benar' }],
    previousQuestion: previous,
  })[1].content;
  assert.match(user, /KONTEKS PERBAIKAN/);
  assert.match(user, /kesulitan tidak sesuai/);
  assert.match(user, /\[ambiguity\] dua opsi benar/);
  assert.match(user, /SOAL-LAMA-YANG-HARUS-DIGANTI/);
  assert.match(user, /soal pengganti/i);
  assert.match(user, /Jangan menyalin/);
  assert.match(user, /tepat pada tingkat kesulitan/);
});

test('question prompt v3 without regeneration context has no repair block', () => {
  const user = buildQuestionMessages({
    count: 1, test: 'TKP', label: 'Pelayanan', goal: 'Goal', difficulty: 'hard',
  })[1].content;
  assert.doesNotMatch(user, /KONTEKS PERBAIKAN/);
  assert.match(user, /optionJustifications/);
  assert.match(user, /setiap opsi berbobot bilangan bulat 1–5/);
});

test('reviewer prompt is versioned and stays separate from the generator prompt', () => {
  assert.deepEqual(REVIEWER_PROMPT, { id: 'question_review', version: '2' });
});

test('solver call is blind to the key, explanation, difficulty claim and generator identity', () => {
  const messages = buildSolverMessages({
    question: candidate,
    test: 'TIU',
    competency,
    targetDifficulty: 'easy',
  });
  assert.equal(messages[0].role, 'system');
  const text = messages.map((message) => message.content).join('\n');
  for (const banned of [
    'answerKey', 'optionScores', 'explanation', 'difficultyAiInitial',
    'generator-a', 'provider/model-secret', 'ai_generated', '"agent"', 'hard',
  ]) {
    assert.equal(text.includes(banned), false, `solver prompt leaks ${banned}`);
  }
  assert.match(text, /"targetDifficulty": "easy"/);
  assert.match(text, /"stem":/);
  assert.match(text, /"options":/);
  assert.match(text, /"assets":/);
  assert.match(text, /SENDIRI/);
  assert.match(text, /Selesaikan soal sebelum menilai/);
  assert.match(text, /"selectedOption"/);
  assert.match(text, /"tkpRanking"/);
  assert.match(text, /"k1"/);
  assert.match(text, /"score": 0 \| 1 \| 2/);
  assert.match(text, /K1 langkah/);
  assert.match(text, /K3' opsi/);
});

test('audit call sees the full candidate and the solver result and verifies every gate', () => {
  const messages = buildAuditMessages({
    question: candidate,
    test: 'TIU',
    competency,
    targetDifficulty: 'easy',
    solver,
  });
  const text = messages.map((message) => message.content).join('\n');
  for (const required of [
    'answerKey', 'optionScores', 'explanation', 'difficultyAiInitial',
    '"k1"', '"score": 0', 'target difficulty', 'PASS', 'REJECT',
    '"issues"', '"instructions"', '"category"',
  ]) {
    assert.equal(text.includes(required), true, `audit prompt lacks ${required}`);
  }
  assert.match(text, /setiap opsi/i);
  assert.match(text, /ambiguitas/i);
  assert.match(text, /K1\+K2\+K3/);
  assert.match(text, /band/i);
  assert.match(text, /jangan menerima klaimnya tanpa bukti/i);
});

test('reviewer input validation refuses an absent target difficulty or solver result', () => {
  assert.throws(() => buildSolverMessages({ question: candidate, test: 'TIU', targetDifficulty: 'extreme' }), /targetDifficulty/);
  assert.throws(() => buildAuditMessages({ question: candidate, test: 'TIU', targetDifficulty: 'easy' }), /solver output/);
});
