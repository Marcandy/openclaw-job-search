import { normalizeCompany } from './role-filter.mjs';
export const boardKey = (b) => b.platform + ':' + b.slug;

// Keep the scheduling signal separate from cached posting content. Count a
// requisition only on its first admission, even after an edit or a 304.
export function sourceRegistry(store, now) {
  store.db.exec(
    'CREATE TABLE IF NOT EXISTS discovery_sources(board TEXT PRIMARY KEY, stats TEXT NOT NULL);CREATE TABLE IF NOT EXISTS discovered_roles(id TEXT PRIMARY KEY)',
  );
  const prior = new Map(
    store.db
      .prepare('SELECT * FROM discovery_sources')
      .all()
      .map((r) => [r.board, JSON.parse(r.stats)]),
  );
  const seen = store.db.prepare('INSERT OR IGNORE INTO discovered_roles VALUES (?)');
  const save = store.db.prepare('INSERT OR REPLACE INTO discovery_sources VALUES (?,?)');
  return {
    prior,
    admit(id) {
      return seen.run(id).changes;
    },
    finish(board, stats, failed) {
      const key = boardKey(board),
        old = prior.get(key) ?? {};
      const failures = failed ? (old.failures ?? 0) + 1 : 0;
      const minutes = failed
        ? Math.min(1440, 15 * 2 ** Math.min(failures, 7))
        : stats.unique
          ? 15
          : 60;
      const next = { ...old, failures, checked: +now, nextCheck: +now + minutes * 60000 };
      if (!failed)
        Object.assign(next, {
          success: +now,
          yield: 0.5 * (old.yield ?? 0) + Math.min(3, stats.unique),
          rejected: stats.rejected,
          lagMs: stats.lagMs ?? null,
          city: stats.city ?? old.city,
        });
      save.run(key, JSON.stringify(next));
    },
  };
}

export function selectBoards(boards, prior, now, budget) {
  const stats = (b) => prior.get(boardKey(b));
  const available = boards.filter((b) => !stats(b) || stats(b).nextCheck <= +now);
  const recent = (b) => stats(b)?.checked ?? -1;
  const oldest = (a, b) => recent(a) - recent(b); // unseen first
  const quota = Math.min(budget, available.length);
  const exploratory = [];
  const exploring = new Set();
  for (const board of available.slice().sort(oldest)) {
    if (exploratory.length >= Math.ceil(0.15 * quota)) break;
    const name = normalizeCompany(board.company);
    if (exploring.has(name)) continue;
    exploring.add(name);
    exploratory.push(board);
  }
  const reserved = new Set(exploratory);
  const ranked = available
    .filter((b) => !reserved.has(b))
    .sort((a, b) => (stats(b)?.yield ?? 0) - (stats(a)?.yield ?? 0) || oldest(a, b));
  // Round-robin markets within productive and cold tiers, then defer repeated employers.
  const groups = new Map();
  for (const board of ranked) {
    const s = stats(board),
      key = (s?.yield ? 'productive' : 'cold') + ':' + (s?.city ?? 'unknown');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(board);
  }
  const chosen = [],
    deferred = [],
    companies = new Set(exploratory.map((b) => normalizeCompany(b.company)));
  for (const tier of ['productive', 'cold']) {
    const queues = [...groups].filter(([k]) => k.startsWith(tier)).map(([, q]) => q);
    while (queues.some((q) => q.length))
      for (const q of queues) {
        const b = q.shift();
        if (!b) continue;
        const company = normalizeCompany(b.company);
        (companies.has(company) ? deferred : chosen).push(b);
        companies.add(company);
      }
  }
  return [...exploratory, ...chosen, ...deferred].slice(0, quota);
}
