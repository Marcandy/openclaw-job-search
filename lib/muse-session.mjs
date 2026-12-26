import { digest } from './runtime.mjs';

// One per controller run. Every transport attempt, including retries, consumes a slot.
export function museSession(store, policy, env = process.env) {
  const settings = policy.modelAnswers ?? {};
  const configured = settings.museMaxAttempts ?? 1 + 2 * policy.dailyLimit;
  const rank = settings.museRankRequests ?? 1;
  const enabled = settings.enabled === true && Number.isSafeInteger(configured) && configured >= 0;
  let remaining = enabled ? configured : 0;
  let rankings =
    rank === 1
      ? 1
      : Number.isSafeInteger(rank) &&
          rank > 1 &&
          String(rank) === env.MUSE_RANK_REQUESTS &&
          settings.museMaxAttempts != null
        ? rank
        : rank > 0
          ? 1
          : 0;
  const version = digest([
    policy.sourceDigest,
    policy.configDigest,
    policy.factsHash,
    policy.answerContextHash,
    policy.resumes,
  ]);
  let available = enabled;
  if (enabled)
    try {
      store.db.exec(
        'CREATE TABLE IF NOT EXISTS muse_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL)',
      );
    } catch {
      available = false;
    }
  return {
    version,
    take(stage) {
      if (!remaining || (stage === 'ranking' && !rankings)) return false;
      remaining--;
      if (stage === 'ranking') rankings--;
      return true;
    },
    get(key) {
      if (!available) return;
      try {
        const value = store.db.prepare('SELECT decision FROM muse_decisions WHERE key=?').get(key);
        if (value) return JSON.parse(value.decision);
      } catch {
        return;
      }
    },
    set(key, value) {
      if (!available) return;
      try {
        store.db
          .prepare('INSERT OR REPLACE INTO muse_decisions VALUES (?,?)')
          .run(key, JSON.stringify(value));
      } catch {
        /* Cache availability never grants or withdraws approval. */
      }
    },
  };
}
