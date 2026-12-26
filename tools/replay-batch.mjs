import { simulateWriting } from './replay-forms.mjs';
import { museSession } from '../lib/muse-session.mjs';
import { EventStore } from '../lib/event-store.mjs';
import { discoverDaily } from '../lib/daily-discovery.mjs';
import { readJson } from '../lib/runtime.mjs';
import { boardEndpoint } from '../lib/board-discovery.mjs';
import { summarizeBatch } from '../lib/batch-metrics.mjs';
import { rankWithMuse, compareCandidates } from '../lib/muse-ranking.mjs';
import { runReplacementQueue } from '../lib/replacement-queue.mjs';

// Raw public feed snapshots only. Never load a runtime, policy, driver or database path.
export function synthetic({ reverse = false } = {}) {
  const boards = Array.from({ length: 36 }, (_, i) => ({
    platform: 'greenhouse',
    slug: 'lab' + i,
    company: 'Lab ' + i,
  }));
  const labels = {},
    outcomes = {};
  function snapshot(history) {
    return boards.slice(0, history ? 30 : 36).map((board, i) => {
      const jobs = [];
      function add(kind, id) {
        const url = 'https://job-boards.greenhouse.io/' + board.slug + '/jobs/' + id;
        jobs.push({
          id,
          title: kind === 'reject' ? 'Software Engineer Intern' : 'Software Engineer',
          location: { name: 'Chicago, IL' },
          absolute_url: url,
          first_published:
            kind === 'undated'
              ? null
              : kind === 'stale'
                ? '2026-12-12T00:00:00Z'
                : history
                  ? '2026-12-21T00:00:00Z'
                  : '2026-12-24T00:00:00Z',
          content:
            kind === 'stretch'
              ? 'Our other teams use Python for customer support.'
              : 'Build and maintain services with Python in production. Develop React applications.',
        });
        labels[url] = kind;
        if (!history)
          outcomes[url] =
            kind !== 'qualified'
              ? 'unavailable'
              : i === 2
                ? 'uncertain'
                : i === 4
                  ? 'question'
                  : 'receipt';
      }
      const productive = i % 2 === 0 || i > 20;
      add(productive !== (reverse && !history) ? 'qualified' : 'reject', history ? 1 : 2);
      if (!history && i % 5 === 0) add('stretch', 3);
      add(['stale', 'undated', 'reject'][i % 3], 4);
      return { board, body: { jobs } };
    });
  }
  return {
    history: snapshot(true),
    current: snapshot(false),
    labels,
    outcomes,
    clock: '2026-12-25T00:20:00Z',
    budget: 20,
  };
}
export async function replay(
  data = synthetic(),
  { assist = false, adaptive = false, writing = false } = {},
) {
  const store = new EventStore(':memory:'),
    config = readJson(new URL('../campaign.config.json', import.meta.url));
  config.sourceFilter.maxPostingAgeDays = 5;
  const report = { batchId: 'simulation', calls: [], results: [] };
  try {
    async function scan(rows, now, budget) {
      const feeds = new Map(rows.map(({ board, body }) => [boardEndpoint(board), body]));
      let reads = 0;
      const result = await discoverDaily(
        store,
        config,
        { boards: rows.map((r) => r.board) },
        {
          now,
          boardBudget: budget,
          adaptive,
          fetcher: async (url) => {
            if (++reads > budget || !feeds.has(String(url))) throw Error('Unrecorded read');
            return Response.json(feeds.get(String(url)));
          },
        },
      );
      return { ...result, reads };
    }
    const now = new Date(data.clock);
    const history = await scan(data.history, new Date(+now - 86400000), data.history.length);
    const { candidates, reads, funnel, errors } = await scan(data.current, now, data.budget);
    const good = (r) => data.labels[r.url] === 'qualified';
    const pool = candidates.map((r) => ({ ...r, score: r.fitScore, bucket: 'primary' }));
    const run = store.startRun();
    report.runId = run;
    report.discovery = { funnel };
    let adjustments = new Map(),
      estimatedTokens = 0,
      confirmed = 0;
    const order = () => pool.slice().sort((a, b) => compareCandidates(a, b, adjustments));
    const session = museSession(
      store,
      { modelAnswers: { enabled: assist }, dailyLimit: 10, sourceDigest: 'fixture-v1' },
      {},
    );
    const record = (c) => report.calls.push(c);
    const estimate = (input, output) => {
      estimatedTokens += Math.ceil((input.length + output.length) / 4);
    };
    const rank = await rankWithMuse(pool, {
      session,
      mode: assist ? 'assist' : 'off',
      key: 'fixture',
      record,
      fetcher: async (_, options) => {
        const inputs = JSON.parse(JSON.parse(options.body).messages[1].content);
        const content = JSON.stringify({
          decisions: inputs.map(({ id, text }) => {
            const evidence = text.match(/(?:with|use) skill/)?.[0] ?? '';
            return {
              id,
              use: evidence ? (text.includes('other teams') ? 'peripheral' : 'core') : 'skip',
              evidence,
            };
          }),
        });
        estimate(options.body, content);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
      },
    });
    adjustments = rank.adjustments;
    report.museRankBatches = [rank.metrics];
    const top = order().slice(0, 10);
    await runReplacementQueue({
      candidates: order,
      replenish: () => false,
      shouldStop: () => (confirmed >= 10 ? 'target' : null),
      attempt: async (r) => {
        const attemptId = r.postingId;
        const outcome = data.outcomes[r.url];
        if (!['receipt', 'uncertain'].includes(outcome)) {
          report.results.push({
            attemptId,
            status: 'skipped',
            blocked: outcome === 'question' ? [{}] : [],
          });
          return;
        }
        if (writing) await simulateWriting({ role: r, session, assist, record, estimate });
        const id = store.claim(run, r, 'simulation');
        store.transition(id, run, 'filling');
        store.transition(id, run, 'submit_started');
        if (outcome === 'uncertain') {
          store.transition(id, run, 'uncertain', { reason: 'simulated timeout' });
          report.results.push({ attemptId, status: 'uncertain', formReady: true });
          return;
        }
        store.transition(id, run, 'submitted', {
          receipt: { url: r.url, text: 'simulated', observedAt: data.clock },
        });
        report.results.push({ attemptId, receiptId: id, status: 'submitted', formReady: true });
        confirmed++;
      },
    });
    const qualified = pool.filter(good).length;
    store.finishRun(run, 'simulation complete');
    return {
      simulation: true,
      writing,
      adaptive,
      fallback: funnel.fallback,
      unique: funnel.unique,
      newBoards: Object.keys(funnel.byBoard).filter((key) => !history.funnel.byBoard[key]).length,
      historyReads: history.reads,
      reads,
      errors: errors.length + history.errors.length,
      qualified,
      per100: reads ? (qualified * 100) / reads : null,
      eligible: pool.length,
      stretch: pool.filter((r) => data.labels[r.url] === 'stretch').length,
      topTen: [top.filter(good).length, top.length],
      cacheHits: funnel.reused,
      rejected: funnel.rejected,
      estimatedWireTokens: estimatedTokens,
      rankStatus: rank.metrics.status,
      rankSent: rank.metrics.sent ?? 0,
      rankCacheHits: rank.metrics.cacheHits ?? 0,
      estimatedWireTokensPerSimulatedReceipt: confirmed ? estimatedTokens / confirmed : null,
      ...summarizeBatch([report]),
    };
  } finally {
    store.close();
  }
}
if (import.meta.main) {
  const [file, ...rest] = process.argv.slice(2);
  if (file === '--reports') {
    const external = rest[0] === '--usage' ? readJson(rest.splice(0, 2)[1]) : undefined;
    console.log(JSON.stringify(summarizeBatch(rest.map(readJson), external)));
  } else {
    const data =
      file === '--forms'
        ? synthetic()
        : file === '--reverse'
          ? synthetic({ reverse: true })
          : file
            ? readJson(file)
            : synthetic();
    for (const options of [{}, { adaptive: true }, { adaptive: true, assist: true }])
      console.log(JSON.stringify(await replay(data, { ...options, writing: file === '--forms' })));
  }
}
