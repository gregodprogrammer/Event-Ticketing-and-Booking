export function createRateLimiter({
  limit = 10,
  windowMs = 60_000,
  now = () => Date.now(),
  maxEntries = 10_000,
} = {}) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new TypeError('limit must be positive');
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0) throw new TypeError('windowMs must be positive');
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) throw new TypeError('maxEntries must be positive');

  const entries = new Map();

  function purge(current) {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= current) entries.delete(key);
    }
  }

  return {
    consume(key) {
      if (typeof key !== 'string' || key.trim() === '') throw new TypeError('rate-limit key is required');
      const current = now();
      purge(current);
      let entry = entries.get(key);
      if (!entry) {
        if (entries.size >= maxEntries) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) entries.delete(oldest);
        }
        entry = { count: 0, resetAt: current + windowMs };
        entries.set(key, entry);
      }
      entry.count += 1;
      const allowed = entry.count <= limit;
      return {
        allowed,
        remaining: Math.max(0, limit - entry.count),
        resetAt: entry.resetAt,
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - current) / 1000)),
      };
    },
    clear() {
      entries.clear();
    },
  };
}
