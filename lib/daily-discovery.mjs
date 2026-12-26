import { recoverDate } from './date-recovery.mjs';
import { activeBlockers } from './facts-and-blockers.mjs';
import { selectBoards, sourceRegistry, boardKey } from './source-registry.mjs';
import { checkKnownBlocker, householdNameMatch, buildBlockerIndex } from './role-filter.mjs';
import { prohibitsApplicationAI } from './question-semantics.mjs';
import { readOfficialPosting } from './official-posting.mjs';
import { officialJobIdentity } from './official-destination.mjs';
import { reviewedScopeAllows } from './reviewed-scope.mjs';
import { approvedBlockedRetry } from './reviewed-retry.mjs';
import { bindCompanyIdentity } from './company-identity.mjs';
import { qualifyRole, rankRole, checkActualLocation } from './role-qualification.mjs';
import { readEvidenceSource, corroborateExcerpt, assertPublicSource } from './source-documents.mjs';
import { applyBatchOverrides } from './application-batch.mjs';
import { rememberPublication } from './publication.mjs';
import { exactRequisition, fetchBoard, pollBoard, usCountry } from './board-discovery.mjs';
import { digest, fileDigest } from './runtime.mjs';
import { bump } from './run-insights.mjs';
import { applicationId } from './event-store.mjs';
import {
  checkTitle,
  checkRoleRelevance,
  checkExperience,
  checkSkillMatch,
  checkEligibility,
  checkSource,
  checkCompensation,
  checkLocation,
  normalizeCompany,
  campaignToday,
} from './role-filter.mjs';
import { evidenceIsCurrent } from './company-evidence.mjs';

const decode = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
export function postedSalary(job) {
  const components =
    job.compensation?.summaryComponents ??
    job.compensation?.compensationTiers?.flatMap((t) => t.components) ??
    [];
  const salaries = components.filter(
    (c) =>
      c.currencyCode === 'USD' &&
      c.compensationType === 'Salary' &&
      c.interval === '1 YEAR' &&
      Number.isFinite(c.minValue) &&
      Number.isFinite(c.maxValue),
  );
  if (salaries.length)
    return {
      salaryMin: Math.min(...salaries.map((s) => s.minValue)),
      salaryMax: Math.max(...salaries.map((s) => s.maxValue)),
    };
  if (
    components.some((c) => c.compensationType === 'Salary') ||
    /\bCAD\b|Canadian dollars|\bEUR\b|\bGBP\b/.test(job.description ?? '')
  )
    return { salaryMin: null, salaryMax: null };
  const matches = [
    ...String(job.description ?? '').matchAll(
      /\$\s*([\d,]+(?:\.\d+)?)\s*([kK])?\s*(?:-|–|—|to)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*([kK])?/g,
    ),
  ];
  const ranges = matches
    .map((m) => [
      Number(m[1].replaceAll(',', '')) * (m[2] ? 1000 : 1),
      Number(m[3].replaceAll(',', '')) * (m[4] ? 1000 : 1),
    ])
    .filter(([lo, hi]) => lo >= 30000 && hi >= lo && hi <= 1000000);
  return ranges.length
    ? {
        salaryMin: Math.min(...ranges.map((r) => r[0])),
        salaryMax: Math.max(...ranges.map((r) => r[1])),
      }
    : { salaryMin: null, salaryMax: null };
}
export function usRemote(job) {
  const meta = job.remoteMetadata ?? {},
    body = job.description ?? '';
  if (
    /(?:not|isn't|is not) (?:a )?remote (?:role|position|opportunity)|100% onsite|fully on[- ]site/i.test(
      body,
    )
  )
    return false;
  if (
    /(?:exclud(?:es|ing)?|except|not available (?:in|to)|cannot hire (?:in|from)).{0,40}(?:New York|\bNY\b)/i.test(
      body,
    )
  )
    return false;
  if (
    /^(?:hybrid|on[- ]?site)$/i.test(meta.workplaceType) ||
    meta.isRemote === false ||
    meta.eligibleUSOffices === false
  )
    return false;
  const usLabel = /\b(?:United States|USA|US)\b|\bU\.S\./i;
  const remote = /\bremote\b/i;
  function permits(label, address, remoteWork) {
    const country = address?.postalAddress?.addressCountry;
    return (
      (remoteWork || remote.test(label)) && (country ? usCountry(country) : usLabel.test(label))
    );
  }
  const remoteWork = /^remote$/i.test(meta.workplaceType) || meta.isRemote === true;
  if (meta.secondaryLocations?.some((s) => permits(s.location, s.address, remoteWork))) return true;
  const primary = meta.primaryLocation ?? job.locations[0] ?? '';
  if (permits(primary, meta.address, remoteWork)) return true;
  // Lever supplies additional locations as strings without postal addresses.
  return job.source === 'lever' && job.locations.slice(1).some((l) => permits(l, null, remoteWork));
}
// Persist only posting-derived decisions. A rule implementation or input change invalidates them.
const screeningVersion = digest(
  [
    'daily-discovery',
    'role-filter',
    'role-qualification',
    'board-discovery',
    'question-semantics',
  ].map((name) => fileDigest(new URL('./' + name + '.mjs', import.meta.url))),
);
export function postingLocation(job, city) {
  if (city.id === 'us-remote') return usRemote(job) ? 'Remote, United States' : null;
  return job.locations.find((l) => checkLocation({ location: l }, city).ok) ?? null;
}
function screenContent(job, config, facts) {
  const remote = usRemote(job),
    city =
      config.cities.find((c) => c.id !== 'us-remote' && postingLocation(job, c)) ??
      (remote ? config.cities.find((c) => c.id === 'us-remote') : null);
  if (!city) return { reason: 'location' };
  if (prohibitsApplicationAI(job.description)) return { reason: 'employer_prohibits_ai' };
  if (!checkTitle(job.title, config).ok) return { reason: 'title' };
  if (!checkRoleRelevance(job, config).ok) return { reason: 'role_relevance' };
  if (!checkExperience(job.description, config).ok) return { reason: 'experience' };
  if (!checkSkillMatch(job, config).ok) return { reason: 'skill_mismatch' };
  if (!checkEligibility(job, config).ok) return { reason: 'eligibility' };
  const qualification = qualifyRole(job, config, facts);
  if (!qualification.ok) return { reason: 'qualification' };
  if (!checkActualLocation(job, city).ok) return { reason: 'work_location' };
  const salary = postedSalary(job);
  if (!checkCompensation(salary, config).ok) return { reason: 'compensation' };
  const ranking = rankRole(job, config);
  return {
    role: {
      ...salary,
      cityId: city.id,
      location: postingLocation(job, city),
      fitScore: ranking.score,
      ranking,
      qualification,
    },
  };
}
function counters() {
  return {
    fetched: 0,
    new: 0,
    changed: 0,
    unique: 0,
    recovered: 0,
    reads: 0,
    notModifiedBoards: 0,
    unchanged: 0,
    screened: 0,
    reused: 0,
    admitted: 0,
    rejected: {},
    elapsedMs: 0,
  };
}
export function checkActivePosting(job, config, now = new Date()) {
  return checkSource(
    { ...job, verifiedActiveOn: campaignToday(config, now) },
    applyBatchOverrides(config),
    now,
  );
}

export async function discoverDaily(
  store,
  config,
  registry,
  {
    fetcher = fetch,
    now = new Date(),
    onProgress = () => {},
    facts = null,
    reviewedRetryPolicy = null,
    structuredBlockers = [],
    adaptive = false,
    boardBudget = Infinity,
    evidenceBudget = 0,
  } = {},
) {
  config = applyBatchOverrides(config);
  const started = performance.now();
  const byBoard = {};
  const jobs = [],
    errors = [];
  const reviewed = reviewedRetryPolicy?.batch?.reviewedCandidates;
  const selectedByBoard = new Map();
  for (const entry of reviewed ?? []) {
    const { platform, slug, id } = officialJobIdentity(entry.url);
    const key = platform + ':' + slug;
    const entries = selectedByBoard.get(key) ?? [];
    entries.push({ url: entry.url, id });
    selectedByBoard.set(key, entries);
  }
  const scopeKey = (board) => {
    try {
      return board.platform + ':' + decodeURIComponent(board.slug);
    } catch {
      return null;
    }
  };
  let cursor = 0,
    checked = 0;
  const sources = sourceRegistry(store, now);
  const blockerIndex = buildBlockerIndex(store.ledgerRows(), config);
  const denied = {},
    uniqueBoards = new Map();
  for (const board of registry.boards.filter(
    (b) =>
      b.disabled !== true &&
      ['ashby', 'greenhouse', 'lever'].includes(b.platform) &&
      (!reviewed || selectedByBoard.has(scopeKey(b))),
  )) {
    if (config.companyProfileFilter && householdNameMatch(board.company, config)) {
      bump(denied, 'denied_employer');
      continue;
    }
    if (!checkKnownBlocker(board, config, blockerIndex).ok) {
      bump(denied, 'known_blocker');
      continue;
    }
    const key = scopeKey(board); // aliases must resolve to one employer
    if (uniqueBoards.has(key)) {
      if (normalizeCompany(uniqueBoards.get(key)?.company) !== normalizeCompany(board.company))
        uniqueBoards.set(key, null);
      bump(denied, 'duplicate_or_conflicting_board');
    } else uniqueBoards.set(key, board);
  }
  const availableBoards = [...uniqueBoards.values()].filter(Boolean);
  if (
    (boardBudget !== Infinity && (!Number.isSafeInteger(boardBudget) || boardBudget < 0)) ||
    !Number.isSafeInteger(evidenceBudget) ||
    evidenceBudget < 0
  )
    throw Error('Invalid discovery budget');
  const boards =
    adaptive && !reviewed
      ? selectBoards(availableBoards, sources.prior, now, boardBudget)
      : availableBoards.slice(0, boardBudget);
  let reads = 0;
  if (reviewed) {
    const available = new Set(boards.map(scopeKey));
    for (const [key, entries] of selectedByBoard) {
      if (available.has(key)) continue;
      for (const { url } of entries)
        errors.push({ board: key, url, reason: 'No enabled board for reviewed requisition' });
    }
  }
  async function worker(end) {
    while (cursor < end && reads < boardBudget) {
      const board = boards[cursor++];
      const key = board.platform + ':' + board.slug;
      const stats = (byBoard[key] ??= counters());
      const boardStart = performance.now();
      const read = async (...args) => {
        if (reads >= boardBudget) throw Error('Board read budget exhausted');
        reads++;
        stats.reads++;
        return fetcher(...args);
      };
      try {
        const selected = selectedByBoard.get(scopeKey(board));
        if (selected && board.platform !== 'ashby') {
          for (const entry of selected) {
            try {
              const job = await readOfficialPosting(
                { url: entry.url, source: board.platform, company: board.company },
                read,
              );
              jobs.push([job, stats]);
            } catch (error) {
              errors.push({ board: key, url: entry.url, reason: error.message });
            }
          }
          // This is a partial read: never mark the employer's other cached jobs inactive.
          continue;
        }
        if (selected) {
          // Ashby's public feed is board-wide. Read it once and keep only approved IDs.
          const ids = new Map(selected.map(({ url }) => [applicationId(url), url]));
          const postingIds = new Set(selected.map(({ id }) => id));
          for (const job of await fetchBoard(board, read, { postingIds })) {
            if (!ids.delete(applicationId(job.url))) continue;
            if (job.description?.trim()) jobs.push([job, stats]);
            else
              errors.push({
                board: key,
                url: job.url,
                reason: 'Official requisition description is unavailable',
              });
          }
          for (const url of ids.values())
            errors.push({ board: key, url, reason: 'Official requisition is unavailable' });
          continue;
        }
        const {
          jobs: fresh,
          changed,
          hashes,
          notModified,
        } = await pollBoard(store, board, read, now.toISOString());
        for (const row of changed) stats[row.change]++;
        stats.notModifiedBoards += Number(notModified);
        stats.unchanged += fresh.length - changed.length;
        for (const job of fresh) jobs.push([job, stats, hashes.get(job.postingId)]);
      } catch (e) {
        errors.push({ board: board.platform + ':' + board.slug, reason: e.message });
      } finally {
        stats.elapsedMs += performance.now() - boardStart;
        checked++;
        onProgress({ checked, total: boards.length });
      }
    }
  }
  const pollThrough = (end) => Promise.all(Array.from({ length: 4 }, () => worker(end)));
  const seen = new Set(),
    pairs = new Set(
      store.db
        .prepare(
          "SELECT record_json FROM applications WHERE state IN ('submitted','uncertain','submit_started')",
        )
        .all()
        .map((a) => {
          const r = JSON.parse(a.record_json);
          return normalizeCompany(r.company) + '::' + String(r.title).toLowerCase().trim();
        }),
    ),
    candidates = [];
  let firstEligibleMs = null,
    tenEligibleMs = null;
  const rulesHash = digest([
    screeningVersion,
    config,
    reviewedRetryPolicy?.allowedCityIds,
    reviewedRetryPolicy?.hash,
    facts,
  ]);
  const today = campaignToday(config, now);
  const allowedCities = reviewedRetryPolicy?.allowedCityIds;
  const screeningConfig = allowedCities
    ? { ...config, cities: config.cities.filter((city) => allowedCities.includes(city.id)) }
    : config;
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS discovery_screens(id TEXT PRIMARY KEY, posting_hash TEXT NOT NULL, rules_hash TEXT NOT NULL, result TEXT NOT NULL)',
  );
  const cached = store.db.prepare(
    'SELECT posting_hash, rules_hash, result FROM discovery_screens WHERE id=?',
  );
  const save = store.db.prepare('INSERT OR REPLACE INTO discovery_screens VALUES(?,?,?,?)');
  const blocked = (job) => activeBlockers(structuredBlockers, job, facts, now).length > 0;
  const duplicate = (job) =>
    (store.get(applicationId(job.url)) && !approvedBlockedRetry(store, job, reviewedRetryPolicy)) ||
    (job.sourceUrl &&
      store.get(applicationId(job.sourceUrl)) &&
      !approvedBlockedRetry(store, { url: job.sourceUrl }, reviewedRetryPolicy)) ||
    pairs.has(normalizeCompany(job.company) + '::' + job.title.toLowerCase().trim());
  // Probe historical winners before committing a finite budget. If their
  // only matches are incidental, spend the remaining slots on colder boards.
  let fallback = false;
  const quota = boards.length;
  if (adaptive && !reviewed && quota > 1 && quota < availableBoards.length) {
    const history = (b) => sources.prior.get(boardKey(b));
    const probe = boards.filter((b) => history(b)?.yield > 0).slice(0, Math.ceil(quota / 5));
    if (probe.length) {
      const sampled = new Set(probe);
      boards.splice(0, quota, ...probe, ...boards.filter((b) => !sampled.has(b)));
      await pollThrough(probe.length);
      const hasCore = jobs.some(([job]) => {
        if (
          !exactRequisition(job) ||
          !checkSource(job, config, now).ok ||
          blocked(job) ||
          duplicate(job)
        )
          return false;
        const screened = screenContent(job, screeningConfig, facts);
        return screened.role?.ranking.reasons.direct.length > 0;
      });
      if (!hasCore) {
        fallback = true;
        const remaining = availableBoards.filter(
          (b) => !sampled.has(b) && (!history(b) || history(b).nextCheck <= +now),
        );
        const cold = selectBoards(
          remaining,
          new Map(
            [...sources.prior].map(([key, s]) => [key, { ...s, yield: s.yield > 0 ? 0 : 1 }]),
          ),
          now,
          quota - probe.length,
        );
        boards.splice(probe.length, quota - probe.length, ...cold);
      }
    }
  }
  await pollThrough(boards.length);
  let evidenceReads = 0;
  const queue = new Map();
  if (evidenceBudget)
    for (const row of jobs) {
      const [job] = row;
      if (
        job.dateEvidence !== 'undated' ||
        !exactRequisition(job) ||
        !reviewedScopeAllows(job, reviewedRetryPolicy) ||
        blocked(job) ||
        duplicate(job) ||
        screenContent(job, screeningConfig, facts).reason
      )
        continue;
      queue.set(applicationId(job.url), row);
    }
  // Rotate unresolved IDs across runs instead of retrying the same first eight.
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS publication_attempts(id TEXT PRIMARY KEY,checked INTEGER NOT NULL)',
  );
  const attempts = new Map(
    store.db
      .prepare('SELECT * FROM publication_attempts')
      .all()
      .map((r) => [r.id, r.checked]),
  );
  const attempted = store.db.prepare('INSERT OR REPLACE INTO publication_attempts VALUES (?,?)');
  const pending = [...queue.values()]
    .sort(
      ([a], [b]) =>
        (attempts.get(a.postingId) ?? 0) - (attempts.get(b.postingId) ?? 0) ||
        a.postingId.localeCompare(b.postingId),
    )
    .slice(0, evidenceBudget);
  async function recover() {
    while (pending.length) {
      const row = pending.shift();
      attempted.run(row[0].postingId, +now);
      try {
        row[0] = await recoverDate(row[0], (...args) => {
          evidenceReads++;
          return fetcher(...args);
        });
        row[1].recovered++;
        row[2] = digest(row[0]);
      } catch {
        /* The ordinary source gate rejects unresolved evidence. */
      }
    }
  }
  await Promise.all(Array.from({ length: 3 }, recover));
  store.transaction(() => {
    for (const [raw, stats, boardHash] of jobs) {
      const job = rememberPublication(store, raw);
      const screenStart = performance.now();
      stats.fetched++;
      try {
        if (!reviewedScopeAllows(job, reviewedRetryPolicy)) {
          bump(stats.rejected, 'outside_reviewed_scope');
          continue;
        }
        if (blocked(job)) {
          bump(stats.rejected, 'known_blocker');
          continue;
        }
        if (seen.has(applicationId(job.url)) || duplicate(job)) {
          bump(stats.rejected, 'duplicate_or_held');
          continue;
        }
        if (!exactRequisition(job)) {
          bump(stats.rejected, 'requisition_mismatch');
          continue;
        }
        const source = checkSource({ ...job, verifiedActiveOn: today }, config, now);
        if (!source.ok) {
          bump(stats.rejected, source.ageReason ?? 'source');
          continue;
        }
        const hash = boardHash ?? digest(job);
        const prior = cached.get(job.postingId);
        if (!boardHash && prior?.posting_hash === hash) stats.unchanged++;
        let screen;
        if (prior?.posting_hash === hash && prior.rules_hash === rulesHash) {
          stats.reused++;
          screen = JSON.parse(prior.result);
        } else {
          stats.screened++;
          screen = screenContent(job, screeningConfig, facts);
          save.run(job.postingId, hash, rulesHash, JSON.stringify(screen));
        }
        if (screen.reason) {
          bump(stats.rejected, screen.reason);
          continue;
        }
        const role = { ...job, ...screen.role, verifiedActiveOn: today };
        stats.admitted++;
        if (!reviewed && sources.admit(applicationId(role.url))) {
          stats.unique++;
          stats.city = role.cityId;
          stats.lagMs = Math.min(stats.lagMs ?? Infinity, +now - Date.parse(job.postedDate));
        }
        seen.add(applicationId(role.url));
        candidates.push(role);
        if (candidates.length === 1) firstEligibleMs = Math.round(performance.now() - started);
        if (candidates.length === 10) tenEligibleMs = Math.round(performance.now() - started);
      } finally {
        stats.elapsedMs += performance.now() - screenStart;
      }
    }
  });
  if (!reviewed)
    for (const board of boards) {
      const key = boardKey(board);
      if (!byBoard[key]) continue;
      sources.finish(
        board,
        byBoard[key],
        errors.some((e) => e.board === key),
      );
    }
  const funnel = counters();
  for (const stats of Object.values(byBoard)) {
    stats.elapsedMs = Math.round(stats.elapsedMs);
    for (const key of [
      'fetched',
      'unique',
      'new',
      'changed',
      'reads',
      'recovered',
      'notModifiedBoards',
      'unchanged',
      'screened',
      'reused',
      'admitted',
    ])
      funnel[key] += stats[key];
    for (const [reason, count] of Object.entries(stats.rejected))
      bump(funnel.rejected, reason, count);
  }
  funnel.elapsedMs = Math.round(performance.now() - started);
  return {
    funnel: {
      ...funnel,
      byBoard,
      denied,
      firstEligibleMs,
      tenEligibleMs,
      evidenceReads,
      evidenceQueued: queue.size,
      fallback,
    },
    candidates: candidates.sort(
      (a, b) => b.fitScore - a.fitScore || a.postingId.localeCompare(b.postingId),
    ),
    errors,
    boards: checked,
  };
}

// Research the best usable openings at each employer. Additional roles beyond
// the remaining company allowance contribute nothing to the research budget.
export function rankResearchTargets(roles, limit, slotsForCompany = () => Infinity) {
  const byCompany = new Map();
  for (const role of roles) {
    const key = normalizeCompany(role.company);
    if (!byCompany.has(key)) byCompany.set(key, []);
    byCompany.get(key).push(role);
  }
  const targets = [];
  for (const group of byCompany.values()) {
    group.sort((a, b) => (b.fitScore ?? 0) - (a.fitScore ?? 0));
    const { company, url } = group[0];
    const slots = slotsForCompany(company);
    if (slots <= 0) continue;
    const priority = group.slice(0, slots).reduce((sum, r) => sum + 1 + (r.fitScore ?? 0), 0);
    targets.push({ company, url, roles: group.length, priority });
  }
  return targets
    .sort((a, b) => b.priority - a.priority || a.company.localeCompare(b.company))
    .slice(0, limit)
    .map(({ company, url, roles }) => ({ company, url, roles }));
}

export function profileCurrent(item, now = new Date()) {
  return (
    item &&
    Date.parse(item.verifiedAt) <= now.getTime() &&
    now.getTime() - Date.parse(item.verifiedAt) < 30 * 86400000 &&
    item.profile?.thrivingSignals?.every((s) => evidenceIsCurrent(s, 24, now))
  );
}
export async function verifyResearchedProfile(
  item,
  {
    store,
    fetcher = fetch,
    now = new Date(),
    browser,
    acceptModelReported = false,
    employerDomain = null,
  } = {},
) {
  const p = item.profile;
  if (
    !item.company ||
    !Number.isFinite(p?.headcountMin) ||
    !Number.isFinite(p?.headcountMax) ||
    p.headcountMin < 1 ||
    p.headcountMax < p.headcountMin ||
    p.headcountMax > 30000 ||
    typeof p.isHouseholdName !== 'boolean' ||
    !p.thrivingSignals?.length
  )
    throw Error('Company profile lacks a sourced size interval or dated signal');
  const cache = new Map();
  const sourceDocuments = [];
  async function corroborate(url, excerpt) {
    if (!cache.has(url))
      cache.set(url, await readEvidenceSource(url, { store, fetcher, now, browser }));
    try {
      sourceDocuments.push(corroborateExcerpt(cache.get(url), decode(excerpt)));
    } catch (error) {
      // Text a page builds with JavaScript is absent from its raw HTML; read
      // it once as a browser renders it before rejecting the excerpt.
      if (!browser || cache.get(url).renderedBy === 'browser') throw error;
      cache.set(
        url,
        await readEvidenceSource(url, { store, fetcher, now, browser, forceBrowser: true }),
      );
      sourceDocuments.push(corroborateExcerpt(cache.get(url), decode(excerpt)));
    }
  }
  // With acceptModelReported, a source the model found but this check cannot
  // confirm (blocked page, paywall, changed wording) still counts. The profile
  // records which sources went unconfirmed; every other rule still applies.
  const unverifiedSources = [];
  async function check(url, excerpt) {
    try {
      await corroborate(url, excerpt);
    } catch (error) {
      if (!acceptModelReported) throw error;
      unverifiedSources.push({ url: assertPublicSource(url).href, reason: error.message });
    }
  }
  await check(p.headcountSourceUrl, p.headcountExcerpt);
  if (
    !/employees|headcount|team members|staff|team (?:of|size)|\d[- ]person|\d[\d,]*\+? people\b/i.test(
      p.headcountExcerpt,
    )
  )
    throw Error('Headcount excerpt must describe employee or team size');
  const sizeText = p.headcountExcerpt.replaceAll(',', '');
  for (const n of [p.headcountMin, p.headcountMax])
    if (!new RegExp('\\b' + n + '\\b').test(sizeText))
      throw Error('Headcount interval does not occur in source excerpt');
  for (const s of p.thrivingSignals) {
    if (!evidenceIsCurrent(s, 24, now)) throw Error('Stale signal');
    await check(s.sourceUrl, s.excerpt);
  }
  const employerIdentity = employerDomain
    ? bindCompanyIdentity(item, employerDomain, cache.get(p.headcountSourceUrl), now)
    : null;
  return {
    ...item,
    ...(employerIdentity ? { employerIdentity } : {}),
    sourceDocuments,
    verifiedAt: now.toISOString(),
    ...(unverifiedSources.length ? { verification: 'model_reported', unverifiedSources } : {}),
  };
}
