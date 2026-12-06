import test from 'node:test';
import assert from 'node:assert/strict';
import { EventStore } from '../lib/event-store.mjs';
import { readJson } from '../lib/runtime.mjs';
import { harvestBoards } from '../tools/harvest-boards.mjs';
import { discoverEmployerDomains } from '../lib/board-identity.mjs';
import { employerDomains } from '../lib/company-identity.mjs';
import { checkEligibility, checkSkillMatch } from '../lib/role-filter.mjs';
import { qualifyRole } from '../lib/role-qualification.mjs';
import { normalizePosting } from '../lib/board-discovery.mjs';
import { readOfficialPosting } from '../lib/official-posting.mjs';
import { discoverDaily, postingLocation, usRemote } from '../lib/daily-discovery.mjs';

const config = readJson(new URL('../campaign.config.json', import.meta.url));
const board = { platform: 'greenhouse', company: 'Example', slug: 'example' };
const now = new Date('2026-11-25T12:00:00Z');
const description = 'Build React and Python APIs with PostgreSQL and AWS.';
function posting(id, extra = {}) {
  return {
    id,
    title: 'Software Engineer',
    location: { name: 'Chicago, IL' },
    absolute_url: 'https://job-boards.greenhouse.io/example/jobs/' + id,
    first_published: now.toISOString(),
    content: description,
    ...extra,
  };
}
const sample = [
  posting(1),
  posting(2, { content: description + ' Full-time role. Internship experience counts.' }),
  posting(3, { content: description + ' Experience with React or Vue is required.' }),
  posting(4, { content: description + ' Production Vue experience is required.' }),
  posting(5, { title: 'Software Engineer Intern', content: 'This is a summer intern role.' }),
  posting(6, {
    location: { name: 'Boston' },
    address: {
      postalAddress: { addressLocality: 'Boston', addressRegion: 'MA', addressCountry: 'US' },
    },
  }),
];
const settings = {
  ...config,
  cities: [...config.cities, { id: 'boston', acceptedLocationAliases: ['Boston, MA'] }],
};
const discover = (store, jobs = sample, options = {}, cfg = settings) =>
  discoverDaily(
    store,
    cfg,
    { boards: [board] },
    {
      now,
      fetcher: async () => Response.json({ jobs }),
      ...options,
    },
  );
test('repeat screening produces the same shortlist as a cold scan', async () => {
  const store = new EventStore(':memory:');
  try {
    const first = await discover(store);
    const second = await discover(store);
    assert.deepEqual(second.candidates, first.candidates);
    assert.deepEqual(
      first.candidates.map((j) => j.postingId),
      [1, 2, 3, 6].map((id) => 'greenhouse:example:' + id),
    );
    assert.equal(first.funnel.screened, 6);
    assert.equal(second.funnel.screened, 0);
    assert.equal(second.funnel.reused, 6);
    assert.equal(second.funnel.unchanged, 6);
    for (const f of [first.funnel, second.funnel, second.funnel.byBoard['greenhouse:example']]) {
      assert.equal(f.fetched, f.admitted + Object.values(f.rejected).reduce((a, b) => a + b, 0));
      assert.ok(f.elapsedMs >= 0);
    }
  } finally {
    store.close();
  }
});

test('cache rechecks live state, changed postings, campaign rules, applicant facts, age and scope', async () => {
  const store = new EventStore(':memory:');
  try {
    const cfg = {
      ...settings,
      sourceFilter: {
        ...settings.sourceFilter,
        maxPostingAgeDays: 5,
        allowVerifiedActiveOlderPostings: false,
      },
    };
    const scan = (jobs, options = {}, c = cfg) => discover(store, jobs, options, c);
    await scan(sample);
    const stale = await scan(sample, { now: new Date(+now + 5 * 86400000 + 1) });
    assert.equal(stale.funnel.reused, 6);
    assert.equal(stale.funnel.rejected.stale_date, 4);
    assert.equal(stale.candidates.length, 0);
    const changed = await scan([
      posting(1, { content: description + ' Rust experience required.' }),
      sample[1],
    ]);
    assert.equal(changed.funnel.screened, 1);
    assert.equal(changed.funnel.reused, 1);
    assert.deepEqual(
      changed.candidates.map((j) => j.postingId),
      ['greenhouse:example:2'],
    );
    assert.equal((await scan([sample[1]], {}, { ...cfg, cities: [] })).candidates.length, 0);
    await scan([sample[1]]);
    assert.equal(
      (
        await scan([sample[1]], {
          facts: { fields: { securityClearance: { value: 'None', uses: ['application'] } } },
        })
      ).funnel.screened,
      1,
    );
    const scoped = await scan(sample, {
      reviewedRetryPolicy: { batch: { reviewedCandidates: [{ url: sample[1].absolute_url }] } },
      fetcher: async () => Response.json(sample[1]),
    });
    assert.equal(scoped.candidates.length, 1);
    assert.equal(scoped.candidates[0].postingId, 'greenhouse:example:2');
    store.importLedger([
      {
        company: 'Example',
        title: 'Other title',
        url: sample[1].absolute_url,
        status: 'submitted',
        timestamp: now.toISOString(),
      },
    ]);
    const held = await scan([sample[1]]);
    assert.equal(held.funnel.rejected.duplicate_or_held, 1);
    assert.equal(held.candidates.length, 0);
    const failed = await scan(sample, { fetcher: async () => Response.error() });
    assert.equal(failed.errors.length, 1);
    assert.equal(failed.funnel.fetched, 0);
  } finally {
    store.close();
  }
});

test('exact-posting and board discovery agree on structured city and remote eligibility', async () => {
  const boston = settings.cities.at(-1);
  for (const [state, accepted] of [
    ['MA', true],
    ['TX', false],
    [null, false],
  ]) {
    const raw = posting(6, {
      location: { name: 'Boston' },
      address: {
        postalAddress: { addressLocality: 'Boston', addressRegion: state, addressCountry: 'USA' },
      },
    });
    const exact = await readOfficialPosting(
      { url: raw.absolute_url, source: 'greenhouse', company: board.company },
      async () => Response.json(raw),
    );
    assert.equal(Boolean(postingLocation(exact, boston)), accepted);
    assert.deepEqual(normalizePosting(board, raw), exact);
  }
  for (const country of ['US', 'USA', 'United States']) {
    const meta = {
      workplaceType: 'Remote',
      secondaryLocations: [
        { location: 'Remote', address: { postalAddress: { addressCountry: country } } },
      ],
    };
    const raw = {
      id: 'one',
      jobUrl: 'https://jobs.ashbyhq.com/example/one',
      location: 'Remote',
      remoteMetadata: meta,
    };
    const ashby = { ...board, platform: 'ashby' };
    assert.equal(usRemote(normalizePosting(ashby, raw)), true);
    for (const workplaceType of ['Hybrid', 'OnSite'])
      assert.equal(usRemote(normalizePosting(ashby, { ...raw, workplaceType })), false);
    assert.equal(usRemote(normalizePosting(ashby, { ...raw, isRemote: false })), false);
  }
  const mixed = {
    locations: ['Remote Canada', 'Boston, US'],
    remoteMetadata: { secondaryLocations: [{ location: 'Boston, US' }] },
  };
  assert.equal(usRemote(mixed), false);
});

test('experience history and skill alternatives preserve independent requirements', () => {
  const role = (description, extra = {}) => ({ title: 'Software Engineer', description, ...extra });
  for (const description of [
    'Internship experience counts.',
    'Prior co-op experience counts.',
    'A prior internship position also counts.',
  ])
    assert.ok(checkEligibility(role(description, { employmentType: 'Full-time' }), config).ok);
  assert.equal(
    checkEligibility(role('Work on APIs.', { employmentType: 'Internship' }), config).ok,
    false,
  );
  assert.equal(checkEligibility(role('This is a co-op position.'), config).ok, false);
  assert.equal(checkEligibility(role('This is a paid 12-week internship.'), config).ok, false);
  for (const list of ['React or Vue', 'Vue or React', 'Angular, Vue.js, or React']) {
    assert.ok(qualifyRole(role('Experience with ' + list + ' is required.'), config).ok, list);
  }
  assert.equal(
    qualifyRole(
      role('Experience with React or Vue is required. Must also have production Vue expertise.'),
      config,
    ).ok,
    false,
  );
  assert.equal(
    qualifyRole(role('Experience with Python or Vue is required.'), { skills: ['Java'] }).ok,
    false,
  );
  assert.ok(checkSkillMatch(role('Experience with Rust or Python is required.'), config).ok);
  assert.equal(
    checkSkillMatch(role('Experience with Rust and Python is required.'), config).ok,
    false,
  );
});

test('harvest verifies exact tenant evidence, refreshes existing unverified boards, and reuses proof', async () => {
  const lead = {
    company: 'Example',
    employerUrl: sample[0].absolute_url,
    companyUrlDirect: 'https://example.test/careers',
  };
  const registry = { boards: [board] };
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    return String(url).includes('boards-api')
      ? Response.json({ jobs: [sample[0]] })
      : new Response(
          '<iframe src="https://boards.greenhouse.io/embed/job_board?for=example"></iframe>',
        );
  };
  const first = await harvestBoards([lead], registry, config, { fetcher, now });
  assert.equal(first.updated.length, 1);
  assert.equal(employerDomains({ boards: first.updated }).get('example'), 'example.test');
  const next = await harvestBoards([lead], { boards: first.updated }, config, { fetcher, now });
  assert.equal(calls, 2);
  assert.deepEqual(next.updated, []);
  const fresh = await harvestBoards([lead], { boards: [] }, config, { fetcher, now });
  assert.equal(fresh.added.length, 1);
  const other = await harvestBoards([lead], registry, config, {
    now,
    fetcher: async (url) =>
      String(url).includes('boards-api')
        ? Response.json({ jobs: [sample[0]] })
        : new Response('<a href="https://job-boards.greenhouse.io/example2/jobs/1">Jobs</a>'),
  });
  assert.equal(other.updated.length, 0);
  assert.equal(other.pending.length, 1);
  const excluded = await harvestBoards([{ ...lead, company: 'Google' }], { boards: [] }, config, {
    fetcher: () => assert.fail('excluded employer fetched'),
    now,
  });
  assert.deepEqual(excluded, {
    leadsWithNewBoards: 0,
    added: [],
    updated: [],
    pending: [],
    rejected: [],
  });
});

test('daily research receives a verified corporate domain and reuses its exact-board proof', async () => {
  const store = new EventStore(':memory:');
  try {
    let requests = 0;
    const fetcher = async () => {
      requests++;
      return new Response('<a href="https://job-boards.greenhouse.io/example/jobs/1">Careers</a>');
    };
    const roles = [
      { company: 'Example', url: sample[0].absolute_url, sourceUrl: 'https://example.test/jobs/1' },
    ];
    const first = await discoverEmployerDomains(store, { boards: [board] }, roles, config, {
      fetcher,
      now,
    });
    const next = await discoverEmployerDomains(store, { boards: [board] }, roles, config, {
      fetcher,
      now,
    });
    assert.equal(first.domains.get('example'), 'example.test');
    assert.equal(next.counts.reused, 1);
    const hosted = await discoverEmployerDomains(
      store,
      { boards: [board] },
      [{ ...roles[0], sourceUrl: sample[0].absolute_url }],
      config,
      { fetcher, now },
    );
    assert.equal(hosted.counts.reused, 1);
    assert.equal(requests, 1);
    const ambiguous = await discoverEmployerDomains(
      store,
      { boards: [board, { ...board, slug: 'namesake' }] },
      roles,
      config,
      { fetcher, now },
    );
    assert.equal(ambiguous.domains.size, 0);
  } finally {
    store.close();
  }
});
