// Small in-memory fixed-window limiter for the public (no-login) endpoints:
// order-tracking codes, locker PIN unlock, B2B quote intake and marketing
// subscribe. Counters live in this process, the same as the OTP challenges,
// so a multi-instance deployment gets a per-instance limit. That is still
// enough to stop a single client guessing PINs or flooding a store's leads.
import type { Request } from "express";

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20000;

// Keep the map bounded even when every counter is still live. Expired
// counters go first; if that is not enough, the oldest tenth goes too (a Map
// iterates in insertion order). Dropping a live counter forgives that key
// early, which is the lesser harm next to a map that grows until the server
// runs out of memory.
function prune(now: number) {
  if (buckets.size < MAX_BUCKETS) return;
  buckets.forEach((bucket, key) => {
    if (bucket.resetAt <= now) buckets.delete(key);
  });
  if (buckets.size < MAX_BUCKETS) return;
  let toDrop = Math.ceil(MAX_BUCKETS / 10);
  for (const key of Array.from(buckets.keys())) {
    if (toDrop-- <= 0) break;
    buckets.delete(key);
  }
}

/** Test hook: how many counters are held right now. */
export function rateLimitBucketCount(): number {
  return buckets.size;
}

function live(key: string, now: number): Bucket | null {
  const bucket = buckets.get(key);
  if (!bucket) return null;
  if (bucket.resetAt <= now) {
    buckets.delete(key);
    return null;
  }
  return bucket;
}

/** Seconds until `key` may be used again, or 0 when it is under `limit`. */
export function retryAfterSeconds(key: string, limit: number): number {
  const now = Date.now();
  const bucket = live(key, now);
  if (!bucket || bucket.count < limit) return 0;
  return Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
}

/** Count one use of `key` in a window of `windowMs`. */
export function recordHit(key: string, windowMs: number): void {
  const now = Date.now();
  prune(now);
  const bucket = live(key, now);
  if (bucket) bucket.count += 1;
  else buckets.set(key, { count: 1, resetAt: now + windowMs });
}

/**
 * Count one use of `key` and say whether it is allowed. Returns 0 when the
 * call is within `limit` per `windowMs`, otherwise the seconds to wait.
 */
export function takeAttempt(key: string, limit: number, windowMs: number): number {
  const wait = retryAfterSeconds(key, limit);
  if (wait > 0) return wait;
  recordHit(key, windowMs);
  return 0;
}

/** Forget one key, for example after a correct password. */
export function clearHits(key: string): void {
  buckets.delete(key);
}

/** Best-effort caller address ("trust proxy" is set in setupAuth). */
export function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

/** Test hook: forget every counter. */
export function resetRateLimits(): void {
  buckets.clear();
}
