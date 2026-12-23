import { prepareMuse, resolveMuse } from './muse-input.mjs';

const instruction =
  'Classify each redacted career question by the primary experience requested. Use only its offered topics. Skip uncertain, mixed or unrelated requests. Return only an ordered JSON array of objects with id (same integer), topic (offered string or skip), evidence (exact contiguous phrase of at least two words from question or empty string for skip).';
export async function suggestMuse(
  questions,
  context,
  { mode = 'off', key = process.env.MODEL_API_KEY, fetcher = fetch } = {},
) {
  const selected = [];
  if (!['shadow', 'review'].includes(mode)) return { selected, metrics: { status: 'off' } };
  const batch = prepareMuse(questions, context);
  const metrics = { mode, count: batch.length, status: 'ineligible', attempts: 0 };
  const result = { selected, metrics };
  if (!batch.length) return result;
  if (!key?.trim()) {
    metrics.status = 'missing_key';
    return result;
  }
  const started = Date.now();
  const deadline = AbortSignal.timeout(15000);
  const body = JSON.stringify({
    model: 'muse-spark-1.3',
    reasoning_effort: 'minimal',
    max_completion_tokens: 600,
    messages: [
      { role: 'system', content: instruction },
      { role: 'user', content: JSON.stringify(batch.map((b) => b.input)) },
    ],
  });
  try {
    for (let i = 0; i < 2 && !deadline.aborted; i++) {
      metrics.attempts++;
      try {
        const response = await fetcher('https://api.meta.ai/v1/chat/completions', {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.any([deadline, AbortSignal.timeout(8000)]),
        });
        if (!response.ok) {
          metrics.status = 'http_' + response.status;
          await response.body?.cancel();
          if (response.status === 429 || response.status >= 500) continue;
          return result;
        }
        const data = await response.json();
        const choice = data.choices?.[0];
        if (choice?.finish_reason !== 'stop' || choice.message?.tool_calls) throw Error();
        const answers = resolveMuse(batch, JSON.parse(choice.message.content));
        metrics.status = 'ok';
        metrics.matches = answers.length;
        metrics.topics = answers.map((a) => context.find((e) => e.id === a.contextId).reuse.topic);
        if (Number.isSafeInteger(data.usage?.total_tokens))
          metrics.tokens = data.usage.total_tokens;
        if (mode === 'review') selected.push(...answers);
        return result;
      } catch (error) {
        if (error?.name === 'TimeoutError') {
          metrics.status = 'timeout';
          continue;
        }
        metrics.status = 'unavailable_or_invalid';
        return result;
      }
    }
    return result;
  } finally {
    metrics.elapsedMs = Date.now() - started;
  }
}
