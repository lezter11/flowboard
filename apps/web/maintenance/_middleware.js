// The whole website while a release is installed: every page is the maintenance screen and nothing can be saved.
// scripts/maintenance.mjs puts page.html in ./page.js, because a function cannot read files.
import page from './page.js';

const HEADERS = { 'Cache-Control': 'no-store', 'Retry-After': '120', 'X-Flowboard-Maintenance': 'on', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
const HEALTH = new Set(['/health/live', '/health/ready', '/health/jobs']);
/** Files that open tabs, sent emails and this page itself still need. */
const FILES = /^\/(_next\/static|maintenance|email)\/|^\/(favicon\.svg|apple-touch-icon\.png)$/;

export async function onRequest({ request, env, next }) {
  const { pathname } = new URL(request.url);
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (read && FILES.test(pathname)) return next();
  // The new API is checked through here before the website opens. No cookie or address detail is passed on.
  if (read && HEALTH.has(pathname) && env.API) return env.API.fetch(new Request(new URL(pathname, request.url), { method: request.method }));
  if (read && pathname === '/release-status.json') return Response.json({ active: true }, { headers: { 'Cache-Control': 'no-store' } });
  // Someone returning from Google sign-in sees the screen, not an error in code.
  if (read && (request.headers.get('accept') ?? '').includes('text/html')) return new Response(page, { status: 503, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' } });
  return Response.json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Flowboard is being updated. Nothing was changed. Try again in a few minutes.' } }, { status: 503, headers: HEADERS });
}
