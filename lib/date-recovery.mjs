import { load } from 'cheerio';
import { responseBytes } from './source-documents.mjs';
import { normalizeCompany } from './role-filter.mjs';
import { exactRequisition } from './board-discovery.mjs';
import { publicationTime } from './publication.mjs';
import { officialJobIdentity } from './official-destination.mjs';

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
  const links = $('link[rel="canonical"]');
  if (links.length !== 1 || links.attr('href') !== job.url) throw Error('Different canonical URL');
  const entries = $('script[type="application/ld+json"]')
    .toArray()
    .flatMap((el) => {
      const data = JSON.parse($(el).text());
      return [data].flat().flatMap((x) => [x, ...(x?.['@graph'] ?? [])]);
    })
    .filter((x) => [x?.['@type']].flat().includes('JobPosting'));
  const [item] = entries;
  const name = item?.hiringOrganization?.name;
  if (
    entries.length !== 1 ||
    item.url !== job.url ||
    typeof name !== 'string' ||
    !normalizeCompany(name) ||
    normalizeCompany(name) !== normalizeCompany(job.company) ||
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
