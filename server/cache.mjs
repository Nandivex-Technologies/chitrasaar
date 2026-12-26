// A small in-memory cache for one server run.

export function createCache(limit = 50) {
  const entries = new Map();
  return {
    async get(key, ttlMs, make) {
      const hit = entries.get(key);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value;
      // Only finished work is kept, so a cancelled or failed call is tried again.
      const value = await make();
      entries.delete(key);
      entries.set(key, { at: Date.now(), value });
      if (entries.size > limit) entries.delete(entries.keys().next().value);
      return value;
    },
  };
}
