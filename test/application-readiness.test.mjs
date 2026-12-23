import test from 'node:test';
import assert from 'node:assert/strict';
import { actionableQuestions } from '../lib/model-answers.mjs';
import { prohibitsApplicationAI } from '../lib/question-semantics.mjs';
test('an unsupported required field prevents spending model calls on partial drafts', () => {
  const safe = { key: 'story', label: 'Describe a project', type: 'textarea', required: true };
  const blocked = (qs) => qs.map((q) => ({ ...q, reason: 'unknown_fact_or_control' }));
  assert.deepEqual(actionableQuestions(blocked([safe]), [safe]), [safe]);
  for (const field of [
    { label: 'Are you a human applicant?' },
    { type: 'combobox', options: [] },
    { kind: 'consent' },
    { key: 'unmapped_7' },
  ]) {
    const qs = [safe, { ...safe, key: 'second', ...field }];
    assert.deepEqual(actionableQuestions(blocked(qs), qs), []);
  }
});
test('employer instructions can appear in public prose before browser inspection', () => {
  for (const text of [
    'No AI-generated cover letters.',
    'Use of generative AI is prohibited.',
    'AI tools are not allowed in the process.',
    'Please do not use AI to answer',
    'Don\u2019t use ChatGPT',
    'AI-generated responses are not accepted',
    'Write responses without using generative AI.',
  ])
    assert.ok(prohibitsApplicationAI(text));
  for (const text of [
    'We build AI systems.',
    'No air travel required.',
    'No AI experience required.',
    "We don't use AI to score applications.",
    'Test code without AI assistants.',
  ])
    assert.equal(prohibitsApplicationAI(text), false);
});
