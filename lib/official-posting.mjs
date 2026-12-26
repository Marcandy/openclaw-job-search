import { recoverDate } from './date-recovery.mjs';
import { publicationTime } from './publication.mjs';
import { checkSource, normalizeCompany } from './role-filter.mjs';
import { applyBatchOverrides } from './application-batch.mjs';
import { exactRequisition, fetchBoard, normalizePosting } from './board-discovery.mjs';
import { officialJobIdentity } from './official-destination.mjs';

// Application tabs often omit the job description. Read the exact requisition
// from its public ATS API; never mistake the form text for job responsibilities.
export async function readOfficialPosting(destination, fetcher = fetch) {
  const { platform, slug, id } = officialJobIdentity(destination.url);
  if (platform !== destination.source) throw Error('Official posting source mismatch');
  if (platform === 'lever' || platform === 'greenhouse') {
    const endpoint =
      platform === 'lever'
        ? `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}/${id}`
        : `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs/${id}?content=true`;
    const response = await fetcher(endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error('Official requisition is unavailable: HTTP ' + response.status);
    const raw = await response.json();
    if (String(raw.id) !== id) throw Error('Official requisition identity mismatch');
    const job = normalizePosting({ platform, slug, company: destination.company }, raw);
    const identity = officialJobIdentity(job.url);
    if (identity.platform !== platform || identity.slug !== slug || identity.id !== id)
      throw Error('Official requisition destination mismatch');
    if (!job.description?.trim()) throw Error('Official requisition description is unavailable');
    return job;
  }
  const jobs = await fetchBoard({ platform, slug, company: destination.company }, fetcher, {
    postingIds: new Set([id]),
  });
  if (jobs.length > 1) throw Error('Conflicting official requisitions');
  const job = jobs.find((posting) => {
    const actual = officialJobIdentity(posting.url);
    return actual.platform === platform && actual.slug === slug && actual.id === id;
  });
  if (!job || !job.description?.trim())
    throw Error('Official requisition or description is unavailable');
  return job;
}

export function requireFresh(job, config, now = new Date()) {
  const check = checkSource(job, applyBatchOverrides(config), now);
  if (!check.ok)
    throw Object.assign(Error(check.reason), { ageReason: check.ageReason ?? 'source' });
  if (!exactRequisition(job)) throw Error('Requisition mismatch');
}
export async function readBoundPosting(
  role,
  config,
  { fetcher = fetch, clock = () => new Date() } = {},
) {
  requireFresh(role, config, clock());
  let job = await readOfficialPosting(role, fetcher);
  if (job.dateEvidence === 'undated') job = await recoverDate(job, fetcher);
  else if (role.publicationField === 'datePosted') {
    const page = await recoverDate({ ...job, postedDate: null, dateEvidence: 'undated' }, fetcher);
    if (publicationTime(page.postedDate) !== publicationTime(job.postedDate))
      job.publicationConflict = true;
  }
  requireFresh(job, config, clock());
  if (
    job.url !== role.url ||
    job.postingId !== role.postingId ||
    normalizeCompany(job.company) !== normalizeCompany(role.company) ||
    publicationTime(job.postedDate) !== publicationTime(role.postedDate)
  )
    throw Object.assign(Error('Official publication evidence changed'), {
      ageReason: 'conflicting_date',
    });
  if (job.title !== role.title || (role.description && job.description !== role.description))
    throw Error('Official posting changed');
  return job;
}
