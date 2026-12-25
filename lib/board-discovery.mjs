import { applyBatchOverrides } from './application-batch.mjs';
import { publicationTime, rememberPublication } from './publication.mjs';
import { checkSource } from './role-filter.mjs';
import { officialApplicationUrl, officialJobIdentity } from './official-destination.mjs';
import { digest, fileDigest } from './runtime.mjs';
import { canonicalizeUrl, checkTitle, checkLocation, checkRoleRelevance } from './role-filter.mjs';
const decodeDescription = (value) =>
  String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
const text = (value) =>
  String(value ?? '')
    .replace(/<\/?(?:p|li|h[1-6]|div|br)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t\r]+/g, ' ')
    .trim();
export function boardEndpoint(board, offset = 0) {
  let slug;
  try {
    slug = decodeURIComponent(board.slug);
  } catch {}
  if (
    !['greenhouse', 'lever', 'ashby'].includes(board.platform) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_. -]{0,119}$/.test(slug ?? '') ||
    slug.includes('..') ||
    !board.company
  )
    throw new Error('Invalid employer board registry entry');
  slug = encodeURIComponent(slug);
  if (board.platform === 'greenhouse')
    return `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
  if (board.platform === 'lever')
    return `https://api.lever.co/v0/postings/${slug}?mode=json&limit=100&skip=${offset}`;
  return `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
}
export const usCountry = (value) =>
  /^(?:US|USA|U\.S\.(?:A\.)?|United States(?: of America)?)$/i.test(String(value ?? '').trim());

function structuredCity(label, address) {
  const { addressLocality, addressRegion, addressCountry } = address?.postalAddress ?? {};
  if (
    !addressLocality ||
    !addressRegion ||
    !usCountry(addressCountry) ||
    label?.trim().toLowerCase() !== addressLocality.trim().toLowerCase()
  )
    return label;
  return addressLocality.trim() + ', ' + addressRegion.trim();
}
export function normalizePosting(board, job) {
  const url = job.absolute_url ?? job.hostedUrl ?? job.jobUrl;
  if (!job.id || !url) throw new Error('Posting missing ID or official URL');
  const meta = job.remoteMetadata ?? {};
  const workplace = job.workplaceType ?? meta.workplaceType;
  const workplaceType =
    { remote: 'Remote', hybrid: 'Hybrid', onsite: 'OnSite', 'on-site': 'OnSite' }[
      String(workplace).toLowerCase()
    ] ?? workplace;
  const address = job.address ?? job.location?.address ?? meta.address;
  const secondary = job.secondaryLocations ?? meta.secondaryLocations ?? [];
  const locations =
    board.platform === 'greenhouse'
      ? [structuredCity(job.location?.name, address)]
      : board.platform === 'lever'
        ? [job.categories?.location, ...(job.categories?.allLocations ?? [])]
        : [
            structuredCity(job.location, address),
            ...secondary.map((x) => structuredCity(x.location, x.address)),
          ];
  const usRemoteOffice =
    board.platform === 'greenhouse' &&
    /^remote$/i.test(job.location?.name?.trim() ?? '') &&
    job.offices?.length &&
    job.offices.every((office) => usCountry(office.location?.split(',').at(-1)));
  const field = { ashby: 'publishedAt', greenhouse: 'first_published' }[board.platform];
  const publicationField = field && job[field] != null ? field : null;
  // Secondary fields cannot supply a publication date. Do not let a
  // structured page silently override inconsistent metadata either.
  const conflict = ['publishedAt', 'first_published', 'datePosted'].some(
    (k) =>
      k !== field &&
      job[k] != null &&
      (!publicationField || publicationTime(job[k]) !== publicationTime(job[field])),
  );

  const createdAt = job.createdAt == null ? NaN : new Date(job.createdAt).getTime();
  return {
    postingId: `${board.platform}:${board.slug}:${job.id}`,
    company: board.company,
    title: job.title ?? job.text,
    locations: [...new Set(locations.filter(Boolean))],
    sourceUrl: canonicalizeUrl(url),
    url: canonicalizeUrl(officialApplicationUrl(board, job.id, url)),
    employerUrl: canonicalizeUrl(officialApplicationUrl(board, job.id, url)),
    source: board.platform,
    description: text(
      [
        decodeDescription(
          job.content ?? job.descriptionPlain ?? job.descriptionHtml ?? job.description,
        ),
        ...(job.lists ?? []).map((section) => `${section.text} ${section.content}`),
        job.additionalPlain ?? job.additional,
        job.salaryDescriptionPlain,
      ]
        .filter(Boolean)
        .join(' '),
    ),
    // Greenhouse publishes first_published; updated_at changes on any edit and is not a posting date.
    postedDate: publicationField ? job[publicationField] : null,
    createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null,
    dateEvidence: publicationField ? 'publication' : 'undated',
    publicationField,
    ...(conflict ? { publicationConflict: true } : {}),
    employmentType: job.employmentType ?? job.categories?.commitment ?? null,
    compensation:
      job.compensation ??
      (job.salaryRange
        ? {
            summaryComponents: [
              {
                currencyCode: job.salaryRange.currency,
                compensationType: 'Salary',
                interval: /year|annual/i.test(job.salaryRange.interval)
                  ? '1 YEAR'
                  : job.salaryRange.interval,
                minValue: job.salaryRange.min,
                maxValue: job.salaryRange.max,
              },
            ],
          }
        : null),
    remoteMetadata: {
      workplaceType: workplaceType ?? (usRemoteOffice ? 'Remote' : undefined),
      isRemote: job.isRemote ?? meta.isRemote,
      secondaryLocations: secondary,
      primaryLocation: locations[0],
      address:
        address ??
        (usRemoteOffice ? { postalAddress: { addressCountry: 'United States' } } : undefined),
      ...(board.platform === 'greenhouse' &&
      job.offices?.length &&
      /^remote$/i.test(job.location?.name?.trim() ?? '')
        ? { eligibleUSOffices: Boolean(usRemoteOffice) }
        : {}),
    },
  };
}
export async function fetchBoard(board, fetcher = fetch, { headers, onResponse, postingIds } = {}) {
  const jobs = [];
  for (let offset = 0; offset <= 9900; offset += 100) {
    const response = await fetcher(boardEndpoint(board, offset), {
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      ...(headers ? { headers } : {}),
    });
    onResponse?.(response);
    if (headers && response.status === 304) return null;
    if (!response.ok) {
      const error = new Error(`Board ${board.platform}/${board.slug} HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    const page = board.platform === 'lever' ? data : data.jobs;
    if (
      board.platform !== 'lever' &&
      (data.next || data.next_page || data.has_more === true || data.meta?.total > page?.length)
    )
      throw Error('Partial board response; cache unchanged');
    if (!Array.isArray(page))
      throw new Error('Unexpected board response; previous cache remains intact');
    for (const job of page)
      if (!postingIds || postingIds.has(String(job?.id))) jobs.push(normalizePosting(board, job));
    if (board.platform !== 'lever' || page.length < 100) return jobs;
  }
  throw new Error('Board pagination exceeded bounded budget; cache is unchanged');
}
const snapshotVersion = digest(
  ['board-discovery', 'official-destination', 'role-filter', 'publication'].map((name) =>
    fileDigest(new URL('./' + name + '.mjs', import.meta.url)),
  ),
);
function initBoardCache(store) {
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS postings(id TEXT PRIMARY KEY,board TEXT NOT NULL,hash TEXT NOT NULL,data_json TEXT NOT NULL,first_seen TEXT NOT NULL,last_seen TEXT NOT NULL,active INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS postings_by_board ON postings(board); CREATE TABLE IF NOT EXISTS company_evidence(company TEXT PRIMARY KEY,data_json TEXT NOT NULL,checked_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS board_validators(board TEXT PRIMARY KEY, representation TEXT NOT NULL, etag TEXT NOT NULL)',
  );
}

export async function pollBoard(store, board, fetcher = fetch, at = new Date().toISOString()) {
  // Lever paginates. A validator for one page cannot prove the entire board is unchanged.
  if (board.platform === 'lever') {
    const jobs = await fetchBoard(board, fetcher);
    return { jobs, ...cacheBoard(store, board, jobs, at), notModified: false };
  }
  initBoardCache(store);
  const key = `${board.platform}:${board.slug}`;
  const representation = digest([snapshotVersion, boardEndpoint(board), board.company]);
  const readValidator = store.db.prepare(
    'SELECT etag FROM board_validators WHERE board=? AND representation=?',
  );
  const previous = readValidator.get(key, representation)?.etag;
  let etag;
  const onResponse = (response) => {
    etag = response.headers?.get('etag');
  };
  let jobs = await fetchBoard(board, fetcher, {
    headers: previous ? { 'If-None-Match': previous } : undefined,
    onResponse,
  });
  if (jobs === null) {
    const cached = store.transaction(() => {
      // Another poll may have replaced this snapshot while the request was in flight.
      if (readValidator.get(key, representation)?.etag !== previous) return null;
      const rows = store.db
        .prepare(
          'SELECT id, hash, data_json FROM postings WHERE board=? AND active=1 ORDER BY rowid',
        )
        .all(key);
      store.db
        .prepare('UPDATE postings SET last_seen=max(last_seen,?) WHERE board=? AND active=1')
        .run(at, key);
      return {
        jobs: rows.map((row) => JSON.parse(row.data_json)),
        changed: [],
        hashes: new Map(rows.map((row) => [row.id, row.hash])),
        total: rows.length,
        notModified: true,
      };
    });
    if (cached) return cached;
    jobs = await fetchBoard(board, fetcher, { onResponse });
  }
  return {
    jobs,
    ...cacheBoard(store, board, jobs, at, etag ? { etag, representation } : null),
    notModified: false,
  };
}

export function cacheBoard(store, board, jobs, at = new Date().toISOString(), validator = null) {
  const key = `${board.platform}:${board.slug}`;
  initBoardCache(store);
  return store.transaction(() => {
    const changed = [],
      hashes = new Map();
    const prior = new Map(
      store.db
        .prepare('SELECT id, hash, active FROM postings WHERE board=?')
        .all(key)
        .map((p) => [p.id, p]),
    );
    const oldPosting = store.db.prepare('SELECT data_json FROM postings WHERE id=?');
    const conflicts = new Set();
    for (const job of jobs) {
      const priorRow = prior.get(job.postingId);
      if (priorRow && priorRow.hash !== digest(job))
        rememberPublication(store, JSON.parse(oldPosting.get(job.postingId).data_json));
      if (rememberPublication(store, job).publicationConflict) conflicts.add(job.postingId);
    }
    const touch = store.db.prepare('UPDATE postings SET last_seen=?,active=1 WHERE id=?');
    const save = store.db.prepare(
      'INSERT INTO postings VALUES (?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,data_json=excluded.data_json,last_seen=excluded.last_seen,active=1',
    );
    for (const [index, raw] of jobs.entries()) {
      const job = conflicts.has(raw.postingId) ? { ...raw, publicationConflict: true } : raw;
      jobs[index] = job;
      const id = job.postingId,
        hash = digest(job),
        old = prior.get(id);
      hashes.set(id, hash);
      if (!old || !old.active || old.hash !== hash)
        changed.push({ ...job, change: old ? 'changed' : 'new' });
      if (old?.hash === hash) touch.run(at, id);
      else save.run(id, key, hash, JSON.stringify(job), at, at);
    }
    const withdraw = store.db.prepare('UPDATE postings SET active=0 WHERE id=?');
    for (const [id, old] of prior) if (old.active && !hashes.has(id)) withdraw.run(id);
    if (validator)
      store.db
        .prepare('INSERT OR REPLACE INTO board_validators VALUES(?,?,?)')
        .run(key, validator.representation, validator.etag);
    else store.db.prepare('DELETE FROM board_validators WHERE board=?').run(key);
    return { changed, total: jobs.length, hashes };
  });
}
export function exactRequisition(job) {
  try {
    const { platform, slug, id } = officialJobIdentity(job.url);
    return (
      platform === job.source &&
      decodeURIComponent(job.postingId) === platform + ':' + slug + ':' + id
    );
  } catch {
    return false;
  }
}
export function triagePostings(jobs, config, at = new Date()) {
  config = applyBatchOverrides(config);
  const cities = Object.fromEntries(config.cities.map((c) => [c.id, { leads: [] }]));
  for (const job of jobs) {
    if (!exactRequisition(job) || !checkSource(job, config, at).ok) continue;
    if (!checkTitle(job.title, config).ok || !checkRoleRelevance(job, config).ok) continue;
    for (const city of config.cities) {
      const location = job.locations.find((l) => checkLocation({ location: l }, city).ok);
      if (location)
        cities[city.id].leads.push({
          ...job,
          cityId: city.id,
          location,
          observedAt: at.toISOString(),
        });
    }
  }
  return { generatedAt: at.toISOString(), cities };
}
