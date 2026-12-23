import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAnswerContext, contextForRole } from '../lib/answer-context.mjs';
import { reuseExactAnswers, modelEligible } from '../lib/model-answers.mjs';
const role = { resumePath: 'cv', company: 'Example' },
  policy = { resumes: { cv: 'a'.repeat(64) }, factsHash: 'b'.repeat(64) };
const reuse = {
  label: 'Share an achievement',
  type: 'textarea',
  topic: 'achievement',
  resumeHash: policy.resumes.cv,
  factsHash: policy.factsHash,
};
const entry = {
  company: 'Example',
  kind: 'experience',
  id: 'one',
  source: 'review',
  approvedBy: 'user',
  approvedAt: '2026-01-01',
  uses: ['application'],
  text: 'I built the first version of our deployment tool.',
  reuse,
};
const context = validateAnswerContext({ version: 1, entries: [entry] });
const scoped = contextForRole(context, role, policy);
const q = { key: 'a', required: true, label: 'Share an  ACHIEVEMENT', type: 'textarea' };
const blocked = (q) => [{ ...q, reason: 'unknown_fact_or_control' }];
function match(question = q, entries = scoped) {
  const plan = { facts: { fields: {} }, answers: {}, blocked: blocked(question) };
  reuseExactAnswers(plan, [question], entries, role);
  return plan.facts.fields[plan.answers.a];
}
test('reuse requires a unique approved question with unchanged evidence', () => {
  assert.equal(match().value, entry.text);
  assert.equal(match().confirmedAt, entry.approvedAt);
  for (const change of [
    { options: ['yes'] },
    { label: 'Other' },
    { type: 'text' },
    { kind: 'consent' },
  ])
    assert.equal(match({ ...q, ...change }), undefined);
  assert.equal(match(q, [...scoped, ...scoped]), undefined);
  for (const change of [{ factsHash: 'c'.repeat(64) }, { resumes: {} }])
    assert.deepEqual(contextForRole(context, role, { ...policy, ...change }), []);
  assert.deepEqual(contextForRole(context, { ...role, company: 'Other' }, policy), []);
  assert.throws(() =>
    validateAnswerContext({ version: 1, entries: [{ ...entry, approvedBy: 'model' }] }),
  );
});
test('human checks never reach model routing', () => {
  for (const label of [
    'Are you applying via an automated script or spoofing?',
    'To confirm you are a human applicant, select the third option',
    'Select all squares with cars',
  ])
    assert.deepEqual(modelEligible(blocked({ ...q, label }), [{ ...q, label }]), []);
});
