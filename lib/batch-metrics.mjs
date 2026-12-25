import { randomUUID } from 'node:crypto';
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
export function usageRecord({
  provider,
  model,
  stage,
  attempt,
  status,
  elapsedMs,
  usage,
  id = randomUUID(),
}) {
  const input = count(usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.input),
    output = count(usage?.completion_tokens ?? usage?.output_tokens ?? usage?.output);
  const cached = count(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cacheRead);
  const total =
    count(usage?.total_tokens ?? usage?.totalTokens ?? usage?.total) ??
    (input !== null && output !== null
      ? input + output + (count(usage?.cacheRead) ?? 0) + (count(usage?.cacheWrite) ?? 0)
      : null);
  const cost = usage?.cost?.total ?? usage?.cost_usd;
  return {
    id,
    provider,
    model,
    stage,
    attempt,
    status,
    elapsedMs,
    input,
    output,
    cached,
    total,
    costUsd: Number.isFinite(cost) && cost >= 0 ? cost : null,
  };
}
function subtotal(calls) {
  const sum = (k) => calls.reduce((n, c) => n + (c[k] ?? 0), 0);
  return {
    calls: calls.length,
    retries: calls.filter((c) => c.attempt > 1).length,
    failures: calls.filter((c) => c.status !== 'ok').length,
    measuredTokens: sum('total'),
    unknownTokens: calls.filter((c) => c.total == null).length,
    measuredUsd: sum('costUsd'),
    unknownCosts: calls.filter((c) => c.costUsd == null).length,
  };
}
// Accept only IDs saved after receipt validation and ledger transition.
export function summarizeBatch(reports) {
  if (!reports[0]?.batchId || reports.some((r) => r.batchId !== reports[0].batchId))
    throw Error('Expected a single batch');
  const calls = new Map(),
    receipts = new Set(),
    questions = new Set(),
    held = new Set();
  for (const r of reports) {
    for (const call of r.calls) calls.set(call.id, call);
    for (const row of r.results) {
      if (row.status === 'submitted' && row.receiptId) receipts.add(row.receiptId);
      if (row.status === 'uncertain') held.add(row.attemptId);
      row.blocked?.forEach((_, i) => questions.add(row.attemptId + '-' + i));
    }
  }
  const list = [...calls.values()],
    total = subtotal(list);
  return {
    ...total,
    receipts: receipts.size,
    uncertain: held.size,
    unresolvedQuestions: questions.size,
    questionsPerReceipt: receipts.size ? questions.size / receipts.size : null,
    measuredTokensPerReceipt:
      receipts.size && (!total.unknownTokens || total.unknownTokens < total.calls)
        ? total.measuredTokens / receipts.size
        : null,
    orchestration: 'unknown',
    totalTokensPerReceipt: null,
    byProvider: Object.fromEntries(
      ['muse', 'openclaw', 'assistant'].map((p) => [
        p,
        p === 'assistant' && !list.some((c) => c.provider === p)
          ? null
          : subtotal(list.filter((c) => c.provider === p)),
      ]),
    ),
    stages: Object.fromEntries(
      [...new Set(list.map((c) => c.stage))].map((s) => [
        s,
        subtotal(list.filter((c) => c.stage === s)),
      ]),
    ),
  };
}
