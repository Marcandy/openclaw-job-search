import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventStore } from '../lib/event-store.mjs';
import { discoverEmployerDomains } from '../lib/board-identity.mjs';
import { readJson } from '../lib/runtime.mjs';
const config = readJson(new URL('../campaign.config.json', import.meta.url));
test('independent employer reads overlap, respect ranked budget and retain verified proofs', async () => {
  const store = new EventStore(':memory:');
  try {
    const boards = Array.from({ length: 6 }, (_, i) => ({
      company: 'Example' + i,
      platform: 'greenhouse',
      slug: 'acme' + i,
    }));
    const roles = boards.map((b) => ({
      company: b.company,
      url: 'https://job-boards.greenhouse.io/' + b.slug + '/jobs/123',
      sourceUrl: 'https://' + b.slug + '.test/careers',
    }));
    let active = 0,
      max = 0;
    const seen = [];
    const fetcher = async (url) => {
      const slug = new URL(url).hostname.split('.')[0];
      seen.push(slug);
      max = Math.max(max, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response(
        '<a href="https://job-boards.greenhouse.io/' +
          (slug === 'acme1' ? 'wrong' : slug) +
          '">Jobs</a>',
      );
    };
    const first = await discoverEmployerDomains(store, { boards }, roles, config, {
      fetcher,
      attemptLimit: 4,
    });
    assert.equal(max, 3);
    assert.deepEqual(seen, ['acme0', 'acme1', 'acme2', 'acme3']);
    assert.deepEqual(first.counts, { verified: 3, reused: 0, pending: 3 });
    assert.equal(first.domains.has('example1'), false);
    const second = await discoverEmployerDomains(store, { boards }, roles, config, {
      fetcher,
      attemptLimit: 0,
    });
    assert.equal(second.counts.reused, 3);
    assert.equal(seen.length, 4);
  } finally {
    store.close();
  }
});
