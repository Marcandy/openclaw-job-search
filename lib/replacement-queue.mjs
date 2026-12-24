// A failed role never satisfies the target. Replenish only after exhausting
// known candidates so cached evidence and ordinary browser work cost no AI tokens.
export async function runReplacementQueue({
  candidates,
  replenish,
  prioritize,
  attempt,
  shouldStop,
  key = (role) => role.url,
}) {
  const attempted = new Set();
  let fresh = true;
  while (true) {
    const stopReason = shouldStop(attempted.size);
    if (stopReason) return { stopReason, attempted: attempted.size };

    const pending = (await candidates()).filter((role) => !attempted.has(key(role)));
    if (fresh && prioritize && pending.length > 1) await prioritize(pending);
    fresh = false;
    const role = pending[0];
    if (!role) {
      if (await replenish()) {
        fresh = true;
        continue;
      }
      return { stopReason: 'eligible_pool_exhausted', attempted: attempted.size };
    }

    attempted.add(key(role));
    await attempt(role);
  }
}
