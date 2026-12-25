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
  assert.equal(result.calls, 1);
  assert.equal(result.rankStatus, 'ok');
  assert.equal(result.unknownTokens, 1);
  assert.ok(result.receipts > 0);
});
