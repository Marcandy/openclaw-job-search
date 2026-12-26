import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../tools/replay-batch.mjs';
import { usageRecord, summarizeBatch } from '../lib/batch-metrics.mjs';
import { requestMuse } from '../lib/muse-provider.mjs';
test('multiple launches and duplicated checkpoints count attempts and receipts once', async () => {
  const report = { batchId: 'a', calls: [], results: [] };
  await requestMuse({
    stage: 'topics',
    metrics: { attempts: 0 },
    record: (c) => report.calls.push(c),
    fetcher: async () =>
      report.calls.length
        ? Response.json({
            usage: { prompt_tokens: 60, completion_tokens: 20, cost_usd: 0.1 },
            choices: [],
          })
        : new Response(null, { status: 429 }),
  });
  const before = summarizeBatch([report]);
  assert.equal(before.measuredTokensPerReceipt, null);
  assert.equal(before.measuredUsd, 0.1);
  const next = {
    batchId: 'a',
    calls: [
      usageRecord({
        provider: 'openclaw',
        stage: 'research',
        status: 'ok',
        attempt: 1,
        usage: { totalTokens: 20 },
      }),
    ],
    results: [{ status: 'submitted', receiptId: 'one' }],
  };
  const m = summarizeBatch([report, report, next, next]);
  assert.equal(m.retries, 1);
  assert.equal(m.failures, 2);
  assert.equal(m.measuredTokensPerReceipt, 100);
  assert.equal(m.unknownTokens, 1);
  assert.equal(m.totalTokensPerReceipt, null);
  assert.throws(() => summarizeBatch([next, { ...next, batchId: 'b' }]));
});
test('frozen replay exercises screening, fake delivery holds and provider without network', async () => {
  const result = await replay(undefined, { assist: true });
  assert.deepEqual(result, await replay(undefined, { assist: true }));
  assert.equal(result.errors, 0);
  assert.equal(result.reads, 20);
  assert.equal(result.calls, 0);
  assert.equal(result.rankStatus, 'ineligible');
  const local = await replay(undefined, { adaptive: true, writing: true });
  const assisted = await replay(undefined, { adaptive: true, assist: true, writing: true });
  assert.equal(assisted.unknownTokens, assisted.calls);
  assert.equal(assisted.receipts, local.receipts);
  assert.equal(assisted.stages.topics.calls, local.stages['form-answers'].calls);
  assert.equal(
    assisted.stages['form-answer-review'].calls,
    local.stages['form-answer-review'].calls,
  );
  assert.ok(assisted.estimatedWireTokens < local.estimatedWireTokens);
  assert.equal(assisted.totalTokensPerReceipt, null);
  assert.ok(result.receipts > 0);
});

test('scope complete orchestration and external usage to all terminal launches', () => {
  const report = {
    batchId: 'a',
    runId: 'r',
    status: 'quota_met',
    calls: [
      usageRecord({
        id: '1',
        provider: 'muse',
        usage: { prompt_tokens: 7, completion_tokens: 3, cost_usd: 0.01 },
      }),
    ],
    results: [{ status: 'submitted', receiptId: 'one' }],
  };
  const second = { ...report, runId: 'r2', calls: [], results: [] };
  const assistant = {
    id: '1',
    runId: 'r2',
    model: 'test',
    provider: 'assistant',
    stage: 'planning',
    status: 'ok',
    attempt: 1,
    usage: {
      input_tokens: 30,
      output_tokens: 5,
      input_tokens_details: { cached_tokens: 8 },
      cost_usd: 0.02,
    },
  };
  const external = {
    version: 1,
    batchId: 'a',
    runIds: ['r', 'r2'],
    complete: true,
    calls: [assistant, assistant],
  };
  const aggregate = (x = external, r = report) => summarizeBatch([r, second], x);
  assert.equal(aggregate().totalTokensPerReceipt, 45);
  assert.equal(aggregate().costPerReceipt, 0.03);
  assert.equal(aggregate().byProvider.assistant.measuredCached, 8);
  assert.equal(aggregate({ ...external, complete: false }).totalTokensPerReceipt, null);
  assert.equal(
    aggregate(external, { ...report, status: 'waiting_for_code' }).totalTokensPerReceipt,
    null,
  );
  assert.equal(aggregate(external, { ...report, status: 'applying' }).totalTokensPerReceipt, null);
  assert.equal(
    aggregate({ ...external, calls: [{ ...assistant, usage: undefined }] }).totalTokensPerReceipt,
    null,
  );
  assert.throws(() => aggregate({ ...external, runIds: ['r'] }));
  assert.throws(() => aggregate({ ...external, batchId: 'b' }));
  assert.throws(() =>
    aggregate({ ...external, calls: [assistant, { ...assistant, usage: { total: 1 } }] }),
  );
  assert.equal(
    usageRecord({
      usage: {
        input_tokens: 30,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 10,
        output_tokens: 5,
      },
    }).total,
    65,
  );
});
