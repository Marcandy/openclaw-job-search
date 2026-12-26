import test from 'node:test';
import assert from 'node:assert/strict';
import { EventStore } from '../lib/event-store.mjs';
import { discoverDaily } from '../lib/daily-discovery.mjs';
import { readBoundPosting } from '../lib/official-posting.mjs';
import { readJson } from '../lib/runtime.mjs';
import { synthetic, replay } from '../tools/replay-batch.mjs';
import { selectBoards } from '../lib/source-registry.mjs';
const config = readJson(new URL('../campaign.config.json', import.meta.url));
const board = { platform: 'lever', company: 'Example', slug: 'example' };
const id = '00000000-0000-0000-0000-000000000001',
  url = 'https://jobs.lever.co/example/' + id;
const raw = {
  id,
  hostedUrl: url,
  text: 'Software Engineer',
  categories: { location: 'Chicago, IL' },
  descriptionPlain: 'Build React applications with Python.',
};
const now = new Date('2026-12-25T12:00:00Z');
const ld = {
  '@type': 'JobPosting',
  url,
  identifier: { value: id },
  hiringOrganization: { name: 'Example Inc.' },
  datePosted: '2026-12-20T12:00:00Z',
};
const page = (item = ld, canonical = url) =>
  new Response(
    '<link rel="canonical" href="' +
      canonical +
      '"><script type="application/ld+json">' +
      JSON.stringify(item) +
      '</script>',
  );
async function scan(store, options = {}) {
  return discoverDaily(
    store,
    config,
    { boards: [board, board, { ...board, slug: 'denied', company: 'Google Inc.' }] },
    {
      now,
      evidenceBudget: 1,
      fetcher: async (u) => (u === url ? page() : Response.json([raw])),
      ...options,
    },
  );
}
test('only exact structured evidence can recover a date, including at final read', async () => {
  const store = new EventStore(':memory:');
  try {
    const result = await scan(store);
    assert.equal(result.funnel.reads, 1);
    assert.equal(result.funnel.evidenceReads, 1);
    assert.equal(result.funnel.denied.denied_employer, 1);
    assert.equal(result.funnel.unique, 1);
    const [r] = result.candidates;
    assert.equal(r.publicationField, 'datePosted');
    await readBoundPosting(r, config, {
      clock: () => now,
      fetcher: async (u) => (u === url ? page() : Response.json(raw)),
    });
    assert.equal((await scan(store)).funnel.unique, 0);
    assert.equal((await scan(store, { now: new Date(+now + 1) })).candidates.length, 0);
    for (const response of [
      page({ ...ld, datePosted: '2026-12-25' }),
      page({ ...ld, identifier: 2 }),
      page({ ...ld, identifier: [id] }),
      page({ ...ld, '@id': url + 'x' }),
      page({ ...ld, url: 'https://example.org/' + id }),
      page({ ...ld, mainEntity: ld }),
      page({ ...ld, hiringOrganization: { name: 'Other' } }),
      page([ld, ld]),
      page(ld, url + 'x'),
      page({ ...ld, url: url + 'x' }),
      page({ ...ld, datePosted: now.toISOString() }),
    ]) {
      const failed = await scan(store, {
        fetcher: async (u) => (u === url ? response : Response.json([raw])),
      });
      assert.equal(failed.candidates.length, 0);
    }
  } finally {
    store.close();
  }
});
test('page budget cannot close cached roles and error cooldown prevents repeated requests', async () => {
  const store = new EventStore(':memory:');
  try {
    await scan(store);
    const fail = await scan(store, {
      boardBudget: 1,
      fetcher: async () => Response.json(Array(100).fill(raw)),
    });
    assert.equal(fail.errors.length, 1);
    assert.equal(fail.funnel.reads, 1);
    assert.equal(store.db.prepare('SELECT active FROM postings').get().active, 1);
    assert.equal((await scan(store, { adaptive: true })).funnel.reads, 0);
  } finally {
    store.close();
  }
});
test('mix new sources with productive markets and avoid duplicate employers', () => {
  const boards = synthetic().current.map((r) => r.board);
  const prior = new Map(
    boards
      .slice(0, 30)
      .map((b, i) => [
        'greenhouse:' + b.slug,
        { checked: 0, nextCheck: 1, yield: 30 - i, city: i < 20 ? 'a' : 'b' },
      ]),
  );
  boards[1].company = boards[0].company;
  const mix = selectBoards(boards, prior, now, 20);
  assert.equal(mix.length, 20);
  assert.equal(mix.filter((b) => !prior.has('greenhouse:' + b.slug)).length, 3);
  assert.equal(new Set(mix.map((b) => b.company)).size, 20);
  assert.ok(mix.includes(boards[20]));
});
test('same history, equal budget, no lookahead at evaluation labels', async () => {
  const data = synthetic();
  const base = await replay(data),
    adaptive = await replay(data, { adaptive: true });
  assert.equal(adaptive.reads, base.reads);
  assert.ok(adaptive.qualified > base.qualified);
  assert.deepEqual(adaptive.topTen, base.topTen);
  const unlabeled = await replay({ ...data, labels: {} }, { adaptive: true });
  assert.equal(unlabeled.receipts, adaptive.receipts);
  assert.equal(unlabeled.qualified, 0);
  const reversed = synthetic({ reverse: true });
  const recovery = await replay(reversed, { adaptive: true });
  assert.equal(recovery.fallback, true);
  assert.equal(recovery.reads, base.reads);
  assert.equal(recovery.errors, 0);
  assert.equal(recovery.qualified, (await replay(reversed)).qualified);
  assert.deepEqual(recovery.topTen, base.topTen);
  assert.equal(adaptive.fallback, false);
});

test('accept exact nested JSON-LD and scoped microdata, reject competing timestamps', async (t) => {
  const store = new EventStore(':memory:');
  t.after(() => store.close());
  const html =
    '<link rel="canonical" href="' +
    url +
    '"><article itemscope itemtype="https://schema.org/JobPosting"><link itemprop="url" href="' +
    url +
    '"><time itemprop="datePosted" datetime="' +
    ld.datePosted +
    '"></time><div itemprop="identifier" itemscope><meta itemprop="value" content="' +
    id +
    '"></div><div itemprop="hiringOrganization" itemscope><span itemprop="name">Example</span></div></article>';
  for (const [response, n] of [
    [
      page(
        {
          mainEntity: {
            ...ld,
            '@type': 'https://schema.org/JobPosting',
            url: undefined,
            '@id': url,
          },
        },
        new URL(url).pathname,
      ),
      1,
    ],
    [new Response(html), 1],
    [
      new Response(
        html.replace('</article>', '<meta itemprop="datePosted" content="2026-12-25"></article>'),
      ),
      0,
    ],
    [new Response(html.replace('>Example<', '>Other<')), 0],
  ]) {
    const result = await scan(store, {
      fetcher: async (u) => (u === url ? response : Response.json([raw])),
    });
    assert.equal(result.candidates.length, n);
  }
});
