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
  const cached = count(
    usage?.prompt_tokens_details?.cached_tokens ??
      usage?.input_tokens_details?.cached_tokens ??
      usage?.cacheRead ??
      usage?.cache_read_input_tokens,
  );
  const additional =
    usage?.input_tokens != null
      ? ['cache_read_input_tokens', 'cache_creation_input_tokens']
      : usage?.input != null
        ? ['cacheRead', 'cacheWrite']
        : [];
  const overhead = additional.reduce(
    (n, k) => n + (usage[k] === undefined ? 0 : (count(usage[k]) ?? NaN)),
    0,
  );
  const total =
    count(usage?.total_tokens ?? usage?.totalTokens ?? usage?.total) ??
    (input !== null && output !== null ? count(input + output + overhead) : null);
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
export function summarizeBatch(reports, external) {
  if (!reports[0]?.batchId || reports.some((r) => r.batchId !== reports[0].batchId))
    throw Error('Expected a single batch');
  const calls = new Map(),
    receipts = new Set(),
    questions = new Set(),
    held = new Set(),
    ready = new Set(),
    launches = new Map();
  function add(call) {
    if (!call.id || !call.provider) throw Error('Missing provider or call ID');
    const key = JSON.stringify([call.provider, call.id]);
    const prior = calls.get(key);
    if (
      prior &&
      ['model', 'stage', 'status', 'attempt', 'input', 'output', 'cached', 'total', 'costUsd'].some(
        (k) => prior[k] !== call[k],
      )
    )
      throw Error('Conflicting records for one call');
    calls.set(key, call);
  }
  for (const r of reports) {
    if (r.runId) launches.set(r.runId, r);
    for (const call of r.calls) add(call);
    for (const row of r.results) {
      if (row.status === 'submitted' && row.receiptId) receipts.add(row.receiptId);
      if (row.formReady || row.status === 'preflight_passed') ready.add(row.attemptId);
      if (row.status === 'uncertain') held.add(row.attemptId);
      row.blocked?.forEach((_, i) => questions.add(row.attemptId + '-' + i));
    }
  }
  // External meters carry counts only, never raw session logs or prompts.
  // Coverage must match every launch, including refills and blocked attempts.
  let coverage = false;
  if (external) {
    const ids = new Set(external.runIds);
    if (
      external.version !== 1 ||
      external.batchId !== reports[0].batchId ||
      !Array.isArray(external.calls) ||
      !Array.isArray(external.runIds) ||
      !ids.size ||
      ids.size !== launches.size ||
      reports.some((r) => !ids.has(r.runId))
    )
      throw Error('External usage scope mismatch');
    for (const c of external.calls) {
      if (
        !c.id ||
        !ids.has(c.runId) ||
        !c.provider ||
        !c.stage ||
        !c.model ||
        !Number.isSafeInteger(c.attempt) ||
        c.attempt < 1 ||
        !c.status
      )
        throw Error('Incomplete external call identity');
      add(usageRecord(c));
    }
    coverage =
      external.complete === true &&
      [...launches.values()].every(
        (r) =>
          [
            'quota_met',
            'quota_already_met',
            'preflight_complete',
            'shortfall',
            'shortfall_with_held_delivery',
          ].includes(r.status) && !r.current,
      );
  }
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
    costPerReceipt:
      coverage && !total.unknownCosts && receipts.size ? total.measuredUsd / receipts.size : null,
    totalUsd: coverage && !total.unknownCosts ? total.measuredUsd : null,
    byProvider: Object.fromEntries(
      [...new Set(['muse', 'openclaw', 'assistant', ...list.map((c) => c.provider)])].map((p) => [
        p,
        p === 'assistant' && !coverage && !list.some((c) => c.provider === p)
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
