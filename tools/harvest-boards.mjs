#!/usr/bin/env node
/**
 * Grow the board registry from a JobSpy discovery sweep (discovery/discover.py).
 *
 * Aggregator leads are never application destinations, but their direct
 * employer links reveal which employers post on Greenhouse, Lever or Ashby.
 * Each new board is fetched through its public API and kept only when it has
 * at least one software role in an approved city that passes the title and
 * household-name gates. Daily discovery then reads those boards like any other.
 *
 * Usage: node tools/harvest-boards.mjs <sweep.json> [--apply]
 */
import { readFileSync, copyFileSync } from 'node:fs';
import { loadRuntime, readJson, atomicJson } from '../lib/runtime.mjs';
import { checkActivePosting } from '../lib/daily-discovery.mjs';
import { exactRequisition, fetchBoard } from '../lib/board-discovery.mjs';
import { verifyBoardHints } from '../lib/board-identity.mjs';
import { employerDomains } from '../lib/company-identity.mjs';
import { postingLocation } from '../lib/daily-discovery.mjs';
import { checkTitle, householdNameMatch } from '../lib/role-filter.mjs';

const ATS = [
  {
    platform: 'greenhouse',
    pattern: /^https:\/\/(?:job-)?boards\.greenhouse\.io\/(?!embed\b)([a-z0-9_-]+)\/jobs\//i,
  },
  {
    platform: 'greenhouse',
    pattern:
      /^https:\/\/(?:job-)?boards\.greenhouse\.io\/embed\/job_app\?(?:.*&)?for=([a-z0-9_-]+)/i,
  },
  { platform: 'lever', pattern: /^https:\/\/jobs\.lever\.co\/([a-z0-9_.-]+)\//i },
  { platform: 'ashby', pattern: /^https:\/\/jobs\.ashbyhq\.com\/([^/?#]+)\//i },
];

/** The ATS board a link belongs to, or null. */
export function boardFromUrl(url) {
  for (const { platform, pattern } of ATS) {
    const match = String(url ?? '').match(pattern);
    if (!match) continue;
    let slug;
    try {
      slug = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
    if (!/^[a-z0-9][a-z0-9_. -]{0,119}$/i.test(slug) || slug.includes('..')) return null;
    // Ashby board names keep their case; the others are lowercase identifiers.
    return { platform, slug: platform === 'ashby' ? slug : slug.toLowerCase() };
  }
  return null;
}

/** Every lead in a sweep report, whatever its nesting. */
export function sweepLeads(report) {
  const leads = [];
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      if ('employerUrl' in value || 'jobUrl' in value) leads.push(value);
      else Object.values(value).forEach(visit);
    }
  };
  visit(report);
  return leads;
}

function boardKey(board) {
  let slug;
  try {
    slug = decodeURIComponent(board.slug);
  } catch {
    return null;
  }
  return board.platform + ':' + (board.platform === 'ashby' ? slug : slug.toLowerCase());
}

export async function harvestBoards(
  report,
  registry,
  config,
  { fetcher = fetch, now = new Date() } = {},
) {
  const known = new Map(registry.boards.map((b) => [boardKey(b), b]));
  const found = new Map();
  for (const lead of sweepLeads(report)) {
    const board = boardFromUrl(lead.employerUrl) ?? boardFromUrl(lead.jobUrl);
    if (!board) continue;
    const key = boardKey(board),
      existing = known.get(key);
    if (existing?.disabled || employerDomains({ boards: existing ? [existing] : [] }).size)
      continue;
    const company = existing?.company || lead.company || board.slug;
    if (householdNameMatch(company, config)) continue;
    const item = found.get(key) ?? { board: existing ?? { ...board, company }, hints: new Set() };
    for (const url of [existing?.identitySourceUrl, lead.companyUrlDirect, lead.companyUrl])
      if (url) item.hints.add(url);
    found.set(key, item);
  }
  const added = [],
    updated = [],
    pending = [],
    rejected = [];
  for (const { board, hints } of found.values()) {
    try {
      const jobs = await fetchBoard(board, fetcher);
      const matching = jobs.filter(
        (job) =>
          exactRequisition(job) &&
          checkActivePosting(job, config, now).ok &&
          checkTitle(job.title, config).ok &&
          config.cities.some((city) => postingLocation(job, city)),
      );
      if (!matching.length) {
        rejected.push({ ...board, reason: 'no matching roles' });
        continue;
      }
      try {
        const verified = await verifyBoardHints(
          board,
          [...matching.map((j) => j.sourceUrl), ...hints],
          { fetcher, now },
        );
        if (known.has(boardKey(board))) updated.push(verified);
        else
          added.push({
            ...verified,
            matching: matching.length,
            disabled: false,
            source: 'jobspy-harvest ' + now.toISOString().slice(0, 10),
          });
      } catch (error) {
        pending.push({ ...board, reason: error.message });
      }
    } catch (error) {
      rejected.push({ ...board, reason: error.message });
    }
  }
  const leadsWithNewBoards = [...found.keys()].filter((key) => !known.has(key)).length;
  return { leadsWithNewBoards, added, updated, pending, rejected };
}

if (process.argv[1]?.endsWith('harvest-boards.mjs')) {
  const [sweepPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!sweepPath) throw Error('Usage: node tools/harvest-boards.mjs <sweep.json> [--apply]');
  const { config } = loadRuntime();
  const registry = readJson(config.paths.boards);
  const result = await harvestBoards(JSON.parse(readFileSync(sweepPath, 'utf8')), registry, config);
  console.log(JSON.stringify(result, null, 2));
  if (process.argv.includes('--apply') && (result.added.length || result.updated.length)) {
    const updates = new Map(result.updated.map((b) => [boardKey(b), b]));
    copyFileSync(
      config.paths.boards,
      config.paths.boards + '.before-harvest-' + Date.now() + '.json',
    );
    registry.boards = [
      ...registry.boards.map((b) => updates.get(boardKey(b)) ?? b),
      ...result.added.map(({ matching, ...board }) => board),
    ];
    atomicJson(config.paths.boards, registry);
    console.log(
      `Added ${result.added.length} boards and verified ${result.updated.length} existing boards`,
    );
  }
}
