import { usageRecord } from './batch-metrics.mjs';
import { prepareMuse, resolveMuse } from './muse-input.mjs';

const instruction =
  'Classify each redacted career question by the primary experience requested. Use only its offered topics. Skip uncertain, mixed or unrelated requests. Return only an ordered JSON array of objects with id (same integer), topic (offered string or skip), evidence (exact contiguous phrase of at least two words from question or empty string for skip).';
export async function suggestMuse(
  questions,
  context,
  { mode = 'off', key = process.env.MODEL_API_KEY, fetcher = fetch, record } = {},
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
  await requestMuse({
    key,
    fetcher,
    record,
    stage: 'topics',
    metrics,
    instruction,
    inputs: batch.map((b) => b.input),
    accept(reply) {
      const answers = resolveMuse(batch, reply);
      metrics.matches = answers.length;
      metrics.topics = answers.map((a) => context.find((e) => e.id === a.contextId).reuse.topic);
      if (mode === 'review') selected.push(...answers);
    },
  });
  return result;
}

// Only the feature adapters construct inputs and bind replies to local records.
export async function requestMuse({
  key,
  fetcher,
  metrics,
  instruction,
  inputs,
  format,
  accept,
  attempts = 2,
  record,
  stage = 'ranking',
}) {
  const started = Date.now();
  const deadline = AbortSignal.timeout(15000);
  const body = JSON.stringify({
    model: 'muse-spark-1.3',
    reasoning_effort: 'minimal',
    max_completion_tokens: 600,
    ...(format ? { response_format: format } : {}),
    messages: [
      { role: 'system', content: instruction },
      { role: 'user', content: JSON.stringify(inputs) },
    ],
  });
  try {
    for (let i = 0; i < attempts && !deadline.aborted; i++) {
      metrics.attempts++;
      const start = Date.now();
      let usage;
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
          return;
        }
        const data = await response.json();
        usage = data.usage;
        const choice = data.choices?.[0];
        if (choice?.finish_reason !== 'stop' || choice.message?.tool_calls) throw Error();
        accept(JSON.parse(choice.message.content));
        metrics.status = 'ok';
        if (Number.isSafeInteger(data.usage?.prompt_tokens))
          metrics.inputTokens = data.usage.prompt_tokens;
        if (Number.isSafeInteger(data.usage?.completion_tokens))
          metrics.outputTokens = data.usage.completion_tokens;
        if (Number.isSafeInteger(data.usage?.total_tokens))
          metrics.tokens = data.usage.total_tokens;
        return;
      } catch (error) {
        if (error?.name === 'TimeoutError') {
          metrics.status = 'timeout';
          continue;
        }
        metrics.status = 'unavailable_or_invalid';
        return;
      } finally {
        record?.(
          usageRecord({
            provider: 'muse',
            model: 'muse-spark-1.3',
            stage,
            attempt: i + 1,
            status: metrics.status,
            elapsedMs: Date.now() - start,
            usage,
          }),
        );
      }
    }
    return;
  } finally {
    metrics.elapsedMs = Date.now() - started;
  }
}
