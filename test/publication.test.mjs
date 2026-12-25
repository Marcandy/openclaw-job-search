import test from 'node:test';
import assert from 'node:assert/strict';
import { EventStore } from '../lib/event-store.mjs';
import { normalizePosting, cacheBoard, triagePostings } from '../lib/board-discovery.mjs';
import { readBoundPosting, requireFresh } from '../lib/official-posting.mjs';
import { applyBatchOverrides } from '../lib/application-batch.mjs';
import { readJson } from '../lib/runtime.mjs';
const config = readJson(new URL('../campaign.config.json', import.meta.url));
const board = { platform: 'greenhouse', slug: 'example', company: 'Example' };
const raw = {
  id: 1,
  absolute_url: 'https://job-boards.greenhouse.io/example/jobs/1',
  title: 'Software Engineer',
  content: 'Build React applications.',
  location: { name: 'Chicago, IL' },
  first_published: '2026-12-19T20:00:00-05:00',
};
const job = normalizePosting(board, raw),
  now = new Date('2026-12-25T01:00:00Z');
test('120 hours inclusive, preserve stricter limits, refuse imprecise dates and conflicts', () => {
  requireFresh(job, config, now);
  assert.throws(() => requireFresh({ ...job, publicationField: 'updated_at' }, config, now));
  assert.throws(() => requireFresh(job, config, new Date(+now + 1)));
  assert.throws(() =>
    requireFresh(
      job,
      applyBatchOverrides(
        { ...config, sourceFilter: { ...config.sourceFilter, maxPostingAgeDays: 3 } },
        { maxPostingAgeDays: 7 },
      ),
      now,
    ),
  );
  for (const date of [
    '2026-12-21',
    '2026-12-21T00:00:00',
    '2026-12-21T24:00:00Z',
    '2026-12-22T00:00:00+18:00',
    '2026-12-22T00:00:00.0001Z',
    null,
  ])
    assert.throws(() => requireFresh({ ...job, postedDate: date }, config, now));
  assert.throws(() =>
    requireFresh(normalizePosting(board, { ...raw, publishedAt: now.toISOString() }), config, now),
  );
  assert.equal(triagePostings([job], config, new Date(+now + 1)).cities.chicago.leads.length, 0);
});
test('a reactivated posting cannot erase original age', () => {
  const store = new EventStore(':memory:');
  try {
    cacheBoard(store, board, [job]);
    cacheBoard(store, board, []);
    const repost = normalizePosting(board, { ...raw, first_published: now.toISOString() });
    const { changed } = cacheBoard(store, board, [repost]);
    assert.throws(() => requireFresh(changed[0], config, now), /Conflicting/);
  } finally {
    store.close();
  }
});
test('exact official read refuses a changed date, tenant, and expiry during verification', async () => {
  const clock = () => now;
  const fetcher = async () => Response.json(raw);
  await readBoundPosting(job, config, { clock, fetcher });
  for (const patch of [
    { first_published: now.toISOString() },
    { absolute_url: raw.absolute_url.replace('example', 'other') },
    { id: 2 },
  ])
    await assert.rejects(
      readBoundPosting(job, config, {
        clock,
        fetcher: async () => Response.json({ ...raw, ...patch }),
      }),
    );
  let tick = 0;
  await assert.rejects(
    readBoundPosting(job, config, { clock: () => new Date(+now + tick++), fetcher }),
    (e) => e.ageReason === 'stale_date',
  );
});
