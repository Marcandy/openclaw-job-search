import { load } from 'cheerio';
import { responseBytes } from './source-documents.mjs';
import { normalizeCompany } from './role-filter.mjs';
import { exactRequisition } from './board-discovery.mjs';
import { publicationTime } from './publication.mjs';
import { officialJobIdentity } from './official-destination.mjs';

// Only consume explicit schema.org JobPosting scopes. Malformed or multiple
// records stay ineligible even when one record looks usable.
const jobType = (t) =>
  ['JobPosting', 'https://schema.org/JobPosting', 'http://schema.org/JobPosting'].includes(t);
function structuredJobs($) {
  const entries = [];
  const visit = (x) => {
    if (Array.isArray(x)) {
      for (const node of x) visit(node);
      return;
    }
    if (!x || typeof x !== 'object') return;
    if ([x['@type']].flat().some(jobType)) entries.push(x);
    for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item'])
      if (x[key]) visit(x[key]);
  };
  $('script[type="application/ld+json"]').each((_, el) => visit(JSON.parse($(el).text())));
  $('[itemscope][itemtype]').each((_, el) => {
    if (!jobType($(el).attr('itemtype'))) return;
    function prop(parent, key) {
      const matches = $(parent)
        .find('[itemprop="' + key + '"]')
        .filter((_, child) => $(child).parents('[itemscope]').first()[0] === parent);
      if (matches.length !== 1) throw Error('Missing or ambiguous ' + key);
      return matches.first();
    }
    const scalar = (node) =>
      node.attr('content') ?? node.attr('datetime') ?? node.attr('href') ?? node.text().trim();
    const org = prop(el, 'hiringOrganization');
    const identifier = prop(el, 'identifier');
    entries.push({
      url: scalar(prop(el, 'url')),
      identifier: scalar(identifier.is('[itemscope]') ? prop(identifier[0], 'value') : identifier),
      datePosted: scalar(prop(el, 'datePosted')),
      hiringOrganization: { name: scalar(prop(org[0], 'name')) },
    });
  });
  return entries;
}
function matchesURL(value, job) {
  if (typeof value !== 'string' || !value.trim() || !/^https:\/\/|^\/(?!\/)/.test(value))
    return false;
  const actual = new URL(value, job.url);
  return !actual.search && !actual.hash && actual.href.replace(/\/$/, '') === job.url;
}
// No arbitrary employer URLs, redirects, page scripts or fuzzy name/title matches.
export async function recoverDate(job, fetcher) {
  if (
    !exactRequisition(job) ||
    job.postedDate !== null ||
    job.dateEvidence !== 'undated' ||
    job.publicationConflict
  )
    throw Error('Not recoverable');
  const url = new URL(job.url);
  if (url.search || url.hash) throw Error('Noncanonical requisition');
  const response = await fetcher(job.url, { redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok || (response.url && response.url !== job.url))
    throw Error('Unavailable official page');
  const $ = load((await responseBytes(response, 1500000)).toString('utf8'));
  const links = $('link[rel~="canonical"]');
  if (links.length !== 1 || !matchesURL(links.attr('href'), job))
    throw Error('Different canonical URL');
  const entries = structuredJobs($);
  const [item] = entries;
  const name = item?.hiringOrganization?.name;
  if (
    entries.length !== 1 ||
    !matchesURL(item.url ?? item['@id'], job) ||
    (item['@id'] != null && !matchesURL(item['@id'], job)) ||
    typeof name !== 'string' ||
    !normalizeCompany(name) ||
    normalizeCompany(name) !== normalizeCompany(job.company) ||
    !['string', 'number'].includes(typeof (item.identifier?.value ?? item.identifier)) ||
    String(item.identifier?.value ?? item.identifier) !== officialJobIdentity(job.url).id ||
    !Number.isFinite(publicationTime(item.datePosted))
  )
    throw Error('Missing or conflicting structured publication evidence');
  return {
    ...job,
    postedDate: item.datePosted,
    dateEvidence: 'publication',
    publicationField: 'datePosted',
  };
}
