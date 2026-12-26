// Require an unambiguous instant. Date.parse alone normalizes nonexistent dates.
export function publicationTime(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3}0*)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(
      value,
    ) ||
    value.endsWith('-00:00')
  )
    return NaN;
  const day = value.slice(0, 10),
    date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().startsWith(day) ? Date.parse(value) : NaN;
}

// An edit or reactivation cannot refresh the age of an existing requisition.
const statements = new WeakMap();
export function rememberPublication(store, job) {
  const time = publicationTime(job.postedDate);
  if (!Number.isFinite(time) || job.dateEvidence !== 'publication') return job;
  if (!statements.has(store.db)) {
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS original_publications(id TEXT PRIMARY KEY, instant INTEGER NOT NULL)',
    );
    statements.set(store.db, {
      save: store.db.prepare('INSERT OR IGNORE INTO original_publications VALUES (?,?)'),
      read: store.db.prepare('SELECT instant FROM original_publications WHERE id=?'),
    });
  }
  const { save, read } = statements.get(store.db);
  let first = read.get(job.postingId);
  if (!first) {
    save.run(job.postingId, time);
    first = read.get(job.postingId);
  }
  return first.instant === time ? job : { ...job, publicationConflict: true };
}
