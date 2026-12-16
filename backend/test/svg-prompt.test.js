/**
 * Prompt v2 carries the SVG illustration contract without editing prompt v1 (AUD-107).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUESTION_PROMPT, buildQuestionMessages } from '../src/prompts/question.v2.js';

test('question prompt version 2 is a new version of the same template id', () => {
  assert.equal(QUESTION_PROMPT.id, 'question.twk_2026');
  assert.equal(QUESTION_PROMPT.version, '2');
});

test('question prompt v2 asks for optional inline SVG on stem and options', () => {
  const messages = buildQuestionMessages({
    count: 1, test: 'TIU', label: 'Figural', goal: 'Goal', difficulty: 'medium',
  });
  const user = messages[1].content;
  assert.match(user, /"assets"/);
  assert.match(user, /"asset"/);
  assert.match(user, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(user, /viewBox/);
  assert.match(user, /Jika mode JSON tidak tersedia/);
});
