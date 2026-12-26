import test from 'node:test';
import assert from 'node:assert/strict';
import { EventStore } from '../lib/event-store.mjs';
import { museSession } from '../lib/muse-session.mjs';
import { rankWithMuse } from '../lib/muse-ranking.mjs';
import { suggestMuse } from '../lib/muse-provider.mjs';
import { qualifyRole } from '../lib/role-qualification.mjs';
import { buildAnswerReviewPrompt, reviewSupportedAnswers } from '../lib/model-answers.mjs';
const policy = {
  modelAnswers: { enabled: true, museMaxAttempts: 2 },
  sourceDigest: 'schema1',
  factsHash: 'v1',
};
const role = (url, description) => ({
  company: 'Private',
  url,
  score: 10,
  bucket: 'primary',
  ranking: { reasons: { context: ['python'] } },
  description,
});
const first = role('a', 'Our team uses Python every day.'),
  second = role('b', 'We formerly used Python in production.');
const pool = [first, second, { ...first, url: 'c' }];
const reply = (items) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(items) } }],
  });
const question = {
  label: 'Describe a time you led a team',
  type: 'textarea',
  required: true,
  key: 'secret',
};
const entry = {
  id: 'hidden',
  text: 'I led a team through a synthetic migration.',
  reuse: { type: 'textarea', topic: 'leadership' },
};
const topic = { topic: 'leadership', id: 0, evidence: 'led a team' };
test('rebind cached fragments to new positions and URLs with no approval or identity in the cache', async (t) => {
  const store = new EventStore(':memory:');
  t.after(() => store.close());
  let inputs;
  const options = {
    mode: 'assist',
    session: museSession(store, policy),
    key: 'fixture',
    fetcher: async (_, o) => {
      inputs = JSON.parse(JSON.parse(o.body).messages[1].content);
      return reply({
        decisions: inputs.map(({ id, text }) =>
          text.includes('formerly')
            ? { id, use: 'peripheral', evidence: 'formerly used skill' }
            : { id, use: 'core', evidence: 'uses skill' },
        ),
      });
    },
  };
  const result = await rankWithMuse(pool, options);
  assert.equal(inputs.length, 2);
  assert.equal(result.adjustments.get('c'), 2);
  const reordered = await rankWithMuse([second, { ...first, url: 'new' }], {
    ...options,
    session: museSession(store, policy),
  });
  assert.equal(reordered.metrics.cacheHits, 2);
  assert.equal(reordered.metrics.attempts, 0);
  assert.equal(reordered.adjustments.get('new'), 2);
  assert.equal(reordered.adjustments.get('b'), -2);
  for (const patch of [{ factsHash: 'v2' }, { sourceDigest: 'v2' }, { configDigest: 'v2' }]) {
    const updated = await rankWithMuse(pool, {
      ...options,
      session: museSession(store, { ...policy, ...patch }),
    });
    assert.equal(updated.metrics.cacheHits, 0);
  }
  const denied = await rankWithMuse(
    pool.map((r) => ({ ...r, description: r.description + ' Do not use AI.' })),
    options,
  );
  assert.equal(denied.adjustments.size, 0);
  assert.equal(denied.metrics.attempts, 0);
});
test('one ranking by default, explicit extra requests and retries share a hard run cap', async (t) => {
  const store = new EventStore(':memory:');
  t.after(() => store.close());
  for (const [settings, env, expected] of [
    [{}, {}, false],
    [{ museRankRequests: 2 }, {}, false],
    [{ museRankRequests: 2 }, { MUSE_RANK_REQUESTS: '2' }, true],
  ]) {
    const session = museSession(
      store,
      { ...policy, modelAnswers: { ...policy.modelAnswers, ...settings } },
      env,
    );
    assert.equal(session.take('ranking'), true);
    assert.equal(session.take('ranking'), expected);
    assert.equal(session.take('topics'), !expected);
    assert.equal(session.take('topics'), false);
  }
  const session = museSession(store, policy);
  const rank = await rankWithMuse(pool, {
    session,
    key: 'test',
    mode: 'assist',
    fetcher: async () => reply({ decisions: [] }),
  });
  assert.equal(rank.metrics.status, 'unavailable_or_invalid');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM muse_decisions').get().n, 0);
  const answer = await suggestMuse([question], [entry], {
    session,
    key: 'x',
    mode: 'review',
    fetcher: async () => new Response(null, { status: 429 }),
  });
  assert.equal(answer.metrics.attempts, 1);
  assert.equal(answer.metrics.status, 'budget_exhausted');
  assert.deepEqual(answer.selected, []);
});
test('scoped topics revalidate local answers, keep consent blocked and require evidence review', async (t) => {
  const store = new EventStore(':memory:');
  t.after(() => store.close());
  const opts = {
    mode: 'review',
    session: museSession(store, policy),
    scope: 'roleA',
    key: 'test',
    fetcher: async () => reply([topic]),
  };
  await suggestMuse([question], [entry], opts);
  const { selected, metrics } = await suggestMuse([{ ...question, key: 'newKey' }], [entry], opts);
  assert.equal(metrics.status, 'cached');
  assert.equal(selected[0].key, 'newKey');
  const other = await suggestMuse([question], [entry], { ...opts, scope: 'roleB' });
  assert.equal(other.metrics.attempts, 1);
  assert.deepEqual(
    (await suggestMuse([{ ...question, kind: 'consent' }], [entry], opts)).selected,
    [],
  );
  assert.deepEqual((await suggestMuse([question], [entry], { ...opts, mode: 'off' })).selected, []);
  assert.deepEqual((await suggestMuse([question], [entry], { ...opts, key: '' })).selected, []);
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM muse_decisions').all()),
    /secret|hidden|migration|roleA/,
  );
  const prompt = buildAnswerReviewPrompt({
    answers: selected,
    answerContext: [entry],
    resumeText: 'private resume',
  });
  assert.doesNotMatch(prompt, /private resume/);
  assert.equal(reviewSupportedAnswers(selected, { reviews: [] }, '', [entry]).accepted.length, 0);
});
test('required administration is a local gap, optional GPU exposure is not', () => {
  const check = (text) =>
    qualifyRole(
      { title: 'Software Engineer', description: 'Build Python APIs. ' + text },
      { skills: ['Python'] },
    );
  assert.equal(
    check('Terraform administration is required. GPU experience is preferred.').ok,
    false,
  );
  assert.equal(check('GPU experience is preferred.').ok, true);
  assert.equal(check('Requirements:\nTerraform administration\nPreferred skills:\nGPU').ok, false);
  assert.equal(check('Preferred skills: GPU experience and Terraform.').ok, true);
});
