import type { Context } from 'hono';
import { HttpError } from './errors.ts';

export function requireJson(c: Context): void {
  const type = c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (type !== 'application/json') throw HttpError.badRequest('Use application/json for this request.', 'INVALID_CONTENT_TYPE');
}
