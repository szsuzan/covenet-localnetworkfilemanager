type Bucket = { count: number; reset: number };

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/** Small in-memory fixed-window limiter for one process. */
export function allowRequest(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [entry, bucket] of buckets) {
      if (bucket.reset <= now) buckets.delete(entry);
    }
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset <= now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}
