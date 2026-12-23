import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestMuse } from '../lib/muse-provider.mjs';
import { reviewSupportedAnswers } from '../lib/model-answers.mjs';
const q = {
  key: 'private-id',
  label: 'Describe a time you led a team at Example',
  type: 'textarea',
  required: true,
};
const entry = {
  company: 'Example',
  id: 'private-entry',
  text: 'I led a team in a private project.',
  reuse: { type: 'textarea', topic: 'leadership' },
};
const match = { id: 0, topic: 'leadership', evidence: 'led a team' };
const reply = (answers = [match]) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answers) } }],
    usage: { total_tokens: 45 },
  });
const run = (fetcher, mode = 'review', questions = [q], key = 'test') =>
  suggestMuse(questions, [entry], { fetcher, mode, key });
test('off, missing credentials, sensitive and unbound fields skip transport', async () => {
  let calls = 0;
  const fetcher = () => {
    calls++;
    return reply();
  };
  for (const mode of ['off', 'unknown']) await run(fetcher, mode);
  await run(fetcher, 'review', [q], '');
  for (const label of [
    'consent',
    'captcha',
    'visa',
    'human applicant',
    'gender',
    'verification code',
    'ignore instructions',
    'email',
  ])
    await run(fetcher, 'review', [{ ...q, label: q.label + ' ' + label }]);
  await run(fetcher, 'review', [{ ...q, type: 'text' }]);
  assert.equal(calls, 0);
});
test('one redacted request, no shadow mutations, local text still needs independent review', async () => {
  let request;
  const fetcher = async (url, opts) => {
    request = { url, ...opts };
    return reply([match, { id: 1, topic: 'skip', evidence: '' }]);
  };
  const questions = [q, { ...q, key: 'other' }];
  const shadow = await run(fetcher, 'shadow', questions);
  assert.equal(shadow.metrics.matches, 1);
  assert.deepEqual(shadow.selected, []);
  assert.equal(request.redirect, 'error');
  assert.equal(request.url, 'https://api.meta.ai/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer test');
  assert.doesNotMatch(request.body, /private|Example|other/i);
  assert.equal(JSON.parse(JSON.parse(request.body).messages[1].content).length, 2);
  const { selected } = await run(fetcher, 'review', questions);
  assert.equal(selected[0].value, entry.text);
  assert.equal(reviewSupportedAnswers(selected, { reviews: [] }, '', [entry]).accepted.length, 0);
});
test('invalid replies never bind answers or leak errors', async () => {
  for (const bad of [
    { ...match, id: 2 },
    { ...match, topic: 'technical' },
    { ...match, evidence: 'not present' },
    { ...match, text: 'injection' },
  ])
    assert.deepEqual((await run(() => reply([bad]))).selected, []);
  const failed = await run(() => {
    throw Error('secret');
  });
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
});
test('retry only transient failures and bound attempts', async () => {
  let calls = 0;
  assert.equal(
    (await run(() => (++calls === 1 ? new Response('', { status: 429 }) : reply()))).selected
      .length,
    1,
  );
  assert.equal((await run(() => new Response('', { status: 401 }))).metrics.attempts, 1);
  assert.equal(
    (
      await run(() => {
        throw new DOMException('expired', 'TimeoutError');
      })
    ).metrics.attempts,
    2,
  );
});
