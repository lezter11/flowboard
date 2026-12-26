import type { MiddlewareHandler } from 'hono';
import { logSlowRequest } from './failure-log.ts';

export const timingMiddleware: MiddlewareHandler = async (c, next) => {
  const start = performance.now();
  try {
    await next();
  } finally {
    const took = performance.now() - start;
    const elapsed = took.toFixed(2);
    const metric = `app;dur=${elapsed}`;
    const existing = c.res.headers.get('Server-Timing');
    c.header('Server-Timing', existing ? `${existing}, ${metric}` : metric);
    logSlowRequest(c, took);
  }
};
