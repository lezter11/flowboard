import { RATE_LIMIT_BINDINGS, type RateLimitBinding, type WindowCounter } from '../../src/services/rate-limit.ts';

// Hold a whole HTTP workflow in one minute even on slow CI. Keep prior windows.
export function fixedWindow() {
  let seconds = 0;
  const counts = new Map<string, number>();
  function increment(bucket: string, key: string, duration: number) {
    const id = JSON.stringify([bucket, key, Math.floor(seconds / duration)]);
    const count = (counts.get(id) ?? 0) + 1;
    counts.set(id, count);
    return count;
  }
  const counter: WindowCounter = {
    async consume(bucket, key, duration) {
      return { count: increment(bucket, key, duration), retryAfterSeconds: duration - seconds % duration };
    },
  };
  return {
    advanceMinute() { seconds += 60; },
    windowCounter: () => counter,
    rateLimiter: (_: unknown, binding: RateLimitBinding) => ({
      async limit(key: string) {
        const rule = RATE_LIMIT_BINDINGS[binding];
        return { success: increment(binding, key, rule.periodSeconds) <= rule.limit };
      },
    }),
  };
}
