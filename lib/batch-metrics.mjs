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
    measuredInput: sum('input'),
    measuredOutput: sum('output'),
    measuredCached: sum('cached'),
    unknownCached: calls.filter((c) => c.cached == null).length,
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
    held = new Set(),
    ready = new Set(),
    launches = new Map();
  for (const r of reports) {
    if (r.runId) launches.set(r.runId, r);
    for (const call of r.calls) {
      if (!call.id) throw Error('Missing local call ID');
      calls.set(call.id, call);
    }
    for (const row of r.results) {
      if (row.status === 'submitted' && row.receiptId) receipts.add(row.receiptId);
      if (row.formReady || row.status === 'preflight_passed') ready.add(row.attemptId);
      if (row.status === 'uncertain') held.add(row.attemptId);
      row.blocked?.forEach((_, i) => questions.add(row.attemptId + '-' + i));
    }
  }
  const coverage = reports.every((r) => r.usageComplete === true);
  const runs = [...launches.values()];
  const boardReads = runs.reduce((n, r) => n + (r.discovery?.funnel?.reads ?? 0), 0);
  const unique = runs.reduce((n, r) => n + (r.discovery?.funnel?.unique ?? 0), 0);
  const list = [...calls.values()],
    total = subtotal(list);
  return {
    ...total,
    formReady: ready.size,
    boardReads,
    uniqueEligible: unique,
    uniqueEligiblePer100: boardReads ? (unique * 100) / boardReads : null,
    screenCacheHits: runs.reduce((n, r) => n + (r.discovery?.funnel?.reused ?? 0), 0),
    museCacheHits: runs.reduce(
      (n, r) =>
        n +
        [
          ...(r.museRankBatches ?? []),
          ...r.results.map((x) => x.modelAnswers?.muse ?? x.muse),
        ].reduce((v, m) => v + (m?.cacheHits ?? 0), 0),
      0,
    ),
    receipts: receipts.size,
    uncertain: held.size,
    unresolvedQuestions: questions.size,
    questionsPerReceipt: receipts.size ? questions.size / receipts.size : null,
    measuredTokensPerReceipt:
      receipts.size && (!total.unknownTokens || total.unknownTokens < total.calls)
        ? total.measuredTokens / receipts.size
        : null,
    orchestration: coverage ? 'included' : 'unknown',
    totalTokensPerReceipt:
      coverage && !total.unknownTokens && receipts.size
        ? total.measuredTokens / receipts.size
        : null,
    totalUsd: coverage && !total.unknownCosts ? total.measuredUsd : null,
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
