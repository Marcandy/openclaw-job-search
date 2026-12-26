import { usageRecord } from '../lib/batch-metrics.mjs';
import { suggestMuse } from '../lib/muse-provider.mjs';
import {
  buildAnswerPrompt,
  buildAnswerReviewPrompt,
  validateModelAnswers,
  reviewSupportedAnswers,
  reusableExperience,
} from '../lib/model-answers.mjs';

// Controlled stress case. Every otherwise ready form asks the same paraphrase.
// No actual token counts or dollar prices are attributed to fabricated replies.
export async function simulateWriting({ role, session, assist, record, estimate }) {
  const q = {
    key: 'example',
    type: 'textarea',
    label: 'Describe a time you led a team',
    required: true,
  };
  const text = 'I led a team that migrated our test suite to a new build system.';
  const entry = {
    id: 'example1',
    company: role.company,
    reuse: { label: 'Share a leadership example', type: 'textarea', topic: 'leadership' },
    text,
  };
  const context = [entry],
    facts = { fields: {} },
    resumeText = text;
  if (reusableExperience(q, context)) throw Error('Fixture must require paraphrase matching');
  const { selected } = await suggestMuse([q], context, {
    session,
    scope: role.url,
    mode: assist ? 'review' : 'off',
    key: 'fixture',
    record,
    fetcher: async (_, opts) => {
      const content = JSON.stringify([{ id: 0, topic: 'leadership', evidence: 'led a team' }]);
      estimate(opts.body, content);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    },
  });
  function simulate(stage, prompt, reply) {
    estimate(prompt, JSON.stringify(reply));
    record(
      usageRecord({ provider: 'openclaw', model: 'simulated', status: 'ok', stage, attempt: 1 }),
    );
    return reply;
  }
  if (!selected.length) {
    const prompt = buildAnswerPrompt({
      role,
      questions: [q],
      facts,
      resumeText,
      answerContext: context,
    });
    const reply = simulate('form-answers', prompt, {
      answers: [{ key: q.key, text, evidence: text, basis: 'resume' }],
    });
    selected.push(...validateModelAnswers([q], reply, facts, resumeText, context).accepted);
  }
  const review = buildAnswerReviewPrompt({
    answers: selected,
    facts,
    resumeText,
    answerContext: context,
  });
  const checked = simulate('form-answer-review', review, {
    reviews: [{ key: q.key, supported: true, confidence: 0.98, evidence: text }],
  });
  if (reviewSupportedAnswers(selected, checked, resumeText, context).accepted[0]?.value !== text)
    throw Error('Simulated answer failed validation');
}
