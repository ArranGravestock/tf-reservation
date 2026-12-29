/**
 * Small in-memory rate limiter. State is per process and resets on restart,
 * which is fine for a single-server site.
 */
const buckets = new Map<string, number[]>();
const MAX_WINDOW_MS = 60 * 60 * 1000;
let lastSweepAt = 0;

function recent(key: string, windowMs: number): number[] {
  const now = Date.now();
  if (now - lastSweepAt > MAX_WINDOW_MS) {
    lastSweepAt = now;
    for (const [k, times] of buckets) if (now - (times.at(-1) ?? 0) > MAX_WINDOW_MS) buckets.delete(k);
  }
  return (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
}

/** True when `key` already has `max` recorded hits inside the window. */
export function isLimited(key: string, max: number, windowMs: number): boolean {
  return recent(key, windowMs).length >= max;
}

export function recordHit(key: string): void {
  buckets.set(key, [...recent(key, MAX_WINDOW_MS), Date.now()].slice(-200));
}

export function clearHits(key: string): void {
  buckets.delete(key);
}

/** Visitor address. Cloudflare sets CF-Connecting-IP, and the app is only reachable through Cloudflare. */
export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}
