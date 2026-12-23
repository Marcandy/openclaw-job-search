import { load } from 'cheerio';
import { createHash } from 'node:crypto';
import { assertPublicSource, fetchPublic, responseBytes } from './source-documents.mjs';
import { normalizeCompany, householdNameMatch } from './role-filter.mjs';
import { officialJobIdentity } from './official-destination.mjs';
import { digest } from './runtime.mjs';
import { employerDomains } from './company-identity.mjs';

// A corporate careers page must link to this exact ATS tenant. A matching
// company name on an aggregator cannot establish identity.
export async function verifyBoardIdentity(board, { fetcher = fetch, now = new Date() } = {}) {
  const slug = decodeURIComponent(board.slug ?? '');
  if (
    !['greenhouse', 'ashby', 'lever'].includes(board.platform) ||
    !/^[a-z0-9][a-z0-9_. -]{0,119}$/i.test(slug) ||
    slug.includes('..') ||
    !board.company?.trim()
  )
    throw Error('Invalid board identity');
  const candidate = { ...board, identityVerifiedAt: now.toISOString() };
  const domains = employerDomains({ boards: [candidate] });
  if (domains.size !== 1) throw Error('Invalid employer domain or careers evidence');
  const host = [...domains.values()][0];
  const source = assertPublicSource(board.identitySourceUrl);
  if (source.hostname !== host && !source.hostname.endsWith('.' + host))
    throw Error('Careers evidence must be on the employer domain');
  const response = await fetchPublic(source.href, fetcher);
  if (!response.ok) throw Error('Careers evidence HTTP ' + response.status);
  const final = assertPublicSource(response.url || source.href);
  if (final.hostname !== host && !final.hostname.endsWith('.' + host))
    throw Error('Careers redirect left employer domain');
  const bytes = await responseBytes(response, 2000000);
  const $ = load(bytes.toString('utf8'));
  const hosts = {
    greenhouse: ['boards.greenhouse.io', 'job-boards.greenhouse.io'],
    ashby: ['jobs.ashbyhq.com'],
    lever: ['jobs.lever.co'],
  };
  const linked = $('a[href],iframe[src],script[src],script[fs-consent-src]')
    .toArray()
    .some((el) => {
      try {
        const script = el.name === 'script';
        const src = script
          ? ($(el).attr('src') ?? $(el).attr('fs-consent-src'))
          : $(el).attr(el.name === 'a' ? 'href' : 'src');
        const u = new URL(src, final);
        if (script && (board.platform !== 'ashby' || !/^\/[^/]+\/embed\/?$/.test(u.pathname)))
          return false;
        return (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.port &&
          hosts[board.platform].includes(u.hostname) &&
          (board.platform === 'greenhouse' && /^\/embed\/(?:job_app|job_board)\/?$/.test(u.pathname)
            ? u.searchParams.getAll('for').length === 1 && u.searchParams.get('for') === slug
            : decodeURIComponent(u.pathname.split('/')[1]) === slug)
        );
      } catch {
        return false;
      }
    });
  if (!linked) throw Error('Careers page does not link to the exact ATS board');
  return {
    ...candidate,
    identitySourceUrl: final.href,
    identitySourceHash: createHash('sha256').update(bytes).digest('hex'),
  };
}

// A batch may omit size and growth research only for an independently verified ATS tenant.
export function hasPinnedEmployerBoard(role, registry) {
  let identity;
  try {
    identity = officialJobIdentity(role.url);
  } catch {
    return false;
  }
  const matching = (registry.boards ?? []).filter((board) => {
    try {
      return (
        !board.disabled &&
        board.platform === identity.platform &&
        decodeURIComponent(board.slug) === identity.slug
      );
    } catch {
      return false;
    }
  });
  if (matching.length !== 1) return false;
  const board = matching[0];
  const name = normalizeCompany(role.company);
  if (
    normalizeCompany(board.company) !== name ||
    !/^[a-f0-9]{64}$/i.test(board.identitySourceHash ?? '')
  )
    return false;
  const host = employerDomains({ boards: [board] }).get(name);
  if (!host) return false;
  const source = new URL(board.identitySourceUrl).hostname;
  return source === host || source.endsWith('.' + host);
}

// A sweep supplies hints. Only the matching tenant link on a corporate page becomes proof.
function corporatePage(raw) {
  try {
    const url = assertPublicSource(raw);
    if (
      /(?:^|\.)(?:indeed\.com|linkedin\.com|ziprecruiter\.com|glassdoor\.com|google\.com|ashbyhq\.com|greenhouse\.io|lever\.co|wellfound\.com|builtin\.com|myworkdayjobs\.com)$/i.test(
        url.hostname,
      )
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export async function verifyBoardHints(board, hints, options = {}) {
  const sources = new Map();
  for (const hint of hints) {
    const page = corporatePage(hint);
    if (!page) continue;
    const domain = board.employerDomain ?? page.hostname.replace(/^www\./, '');
    for (const url of [page.href, new URL('/careers', page).href]) sources.set(url, domain);
  }
  let reason = 'Missing corporate careers URL';
  for (const [identitySourceUrl, employerDomain] of [...sources].slice(0, 4)) {
    try {
      return await verifyBoardIdentity({ ...board, employerDomain, identitySourceUrl }, options);
    } catch (error) {
      reason = error.message;
    }
  }
  throw Error(reason);
}

// Backfill existing registered boards only when a qualifying official posting supplies
// a corporate source. The pinned registry and its existing identities take precedence.
export async function discoverEmployerDomains(
  store,
  registry,
  roles,
  config,
  { fetcher = fetch, now = new Date(), attemptLimit = 6, concurrency = 3 } = {},
) {
  const domains = employerDomains(registry),
    byCompany = new Map(),
    targets = new Map();
  const counts = { verified: 0, reused: 0, pending: 0 };
  for (const b of registry.boards) {
    if (b.disabled) continue;
    const name = normalizeCompany(b.company);
    const entries = byCompany.get(name) ?? [];
    entries.push(b);
    byCompany.set(name, entries);
  }
  for (const r of roles) {
    const name = normalizeCompany(r.company),
      boards = byCompany.get(name);
    if (domains.has(name) || boards?.length !== 1 || householdNameMatch(r.company, config))
      continue;
    const board = boards[0];
    let identity;
    try {
      identity = officialJobIdentity(r.url);
    } catch {
      continue;
    }
    if (board.platform !== identity.platform || decodeURIComponent(board.slug) !== identity.slug)
      continue;
    const hints = targets.get(board) ?? new Set();
    for (const url of [board.identitySourceUrl, r.sourceUrl])
      if (corporatePage(url)) hints.add(url);
    targets.set(board, hints);
  }
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS discovered_board_identities(board TEXT PRIMARY KEY,input_hash TEXT NOT NULL,checked_at TEXT NOT NULL,proof TEXT)',
  );
  const saved = store.db.prepare('SELECT * FROM discovered_board_identities WHERE board=?');
  const save = store.db.prepare(
    'INSERT OR REPLACE INTO discovered_board_identities VALUES(?,?,?,?)',
  );
  const pending = [];
  const budget = AbortSignal.timeout(45000);
  for (const [board, hints] of targets) {
    const key = board.platform + ':' + board.slug,
      name = normalizeCompany(board.company);
    const prior = saved.get(key),
      proofKey = digest(board),
      pendingKey = digest([board, [...hints].sort()]);
    const age = now - Date.parse(prior?.checked_at);
    if (
      prior &&
      prior.input_hash === (prior.proof ? proofKey : pendingKey) &&
      age >= 0 &&
      age < (prior.proof ? 30 : 1) * 86400000
    ) {
      if (prior.proof) {
        domains.set(name, JSON.parse(prior.proof).employerDomain);
        counts.reused++;
      } else counts.pending++;
      continue;
    }
    if (!hints.size || pending.length >= attemptLimit || budget.aborted) {
      counts.pending++;
      continue;
    }
    pending.push({ board, hints, key, name, proofKey, pendingKey });
  }
  // Reserve slots in ranked order before starting independent public requests.
  // Cache and ledger access stay on the main thread.
  let cursor = 0;
  async function worker() {
    while (cursor < pending.length) {
      const { board, hints, key, name, proofKey, pendingKey } = pending[cursor++];
      if (budget.aborted) {
        counts.pending++;
        continue;
      }
      try {
        const perEmployer = AbortSignal.timeout(12000);
        const boundedFetch = (url, options) =>
          fetcher(url, {
            ...options,
            signal: AbortSignal.any([budget, perEmployer, options.signal]),
          });
        const proof = await verifyBoardHints(board, hints, { fetcher: boundedFetch, now });
        save.run(key, proofKey, now.toISOString(), JSON.stringify(proof));
        domains.set(name, proof.employerDomain);
        counts.verified++;
      } catch {
        // Never cache a global timeout as a failed employer check.
        if (!budget.aborted) save.run(key, pendingKey, now.toISOString(), null);
        counts.pending++;
      }
    }
  }
  const workers = Number.isInteger(concurrency) ? Math.min(3, Math.max(1, concurrency)) : 3;
  await Promise.all(Array.from({ length: Math.min(pending.length, workers) }, worker));
  return { domains, counts };
}
