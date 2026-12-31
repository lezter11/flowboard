import { workspaceSql, workspaceRows, projectSql, projectRows } from '../../adapters/rbac.ts';
import { nameState, nameColumns } from '../../adapters/session.ts';
import { ownedActiveProjectsSql } from '../../adapters/quotas.ts';
import { pageAuth } from '../middleware/page.ts';
import { requireJson } from '../require-json.ts';
import { preference, summaryAvailable, unsubscribeHash } from '../../adapters/daily-summary.ts';
import { Hono, type Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { authMiddleware, optionalAuthMiddleware, SESSION_COOKIE_NAME } from '../middleware/auth.ts';
import { getOwnedWorkspaces, getAccessibleProjects } from '../../adapters/rbac.ts';
import { writeLastLocation } from '../../adapters/last-location.ts';
import { getPool } from '../../adapters/postgres.ts';
import { LIVE_HEADER } from '@flowboard/contracts';
import { liveOn, type LiveBindings } from '../../services/live.ts';
import { limitsOf, type Limits } from '../../services/limits.ts';
import {
  createDevUserAndSession,
  getClearSessionCookieOptions,
  getSessionCookieOptions,
  getUserByEmail,
  readSessionState,
  revokeAllSessions,
  revokeSession,
  saveUserName,
  updateUserProfile,
} from '../../adapters/session.ts';
import { HttpError } from '../errors.ts';
import { adminSecretMatches } from '../admin-secret.ts';
import {
  getSessionResponseSchema,
  parseOrThrow,
  saveNameInputSchema,
  updateLastLocationInputSchema,
  updateProfileInputSchema,
} from '@flowboard/contracts';

const devLoginRequestSchema = z.object({
  email: z.string().email(),
  displayName: z.string().trim().min(1).max(100).optional(),
});

export const sessionRoutes = new Hono<{
  Variables: {
    requestId: string;
    actor?: import('@flowboard/contracts').SessionActor;
    sessionId?: string;
    limits?: Limits;
  };
}>();

sessionRoutes.get('/summary', authMiddleware, async (c) => {
  c.header('Cache-Control','private, no-store');
  return c.json({ data: await preference(getPool(c), c.get('actor')!.id) });
});

sessionRoutes.put('/summary', authMiddleware, async (c) => {
  requireJson(c);
  const input = parseOrThrow(z.object({ enabled: z.boolean(), timezone: z.string().min(1).max(80) }).strict(), await c.req.json());
  const pool = getPool(c);
  if (input.enabled && !(await pool.query('SELECT FROM pg_timezone_names WHERE name=$1',[input.timezone])).rowCount) {
    throw HttpError.badRequest('Choose a valid time zone.');
  }
  const saved = await preference(pool,c.get('actor')!.id,input.enabled ? input.timezone : null);
  if (!saved.available) throw HttpError.conflict('SUMMARY_UNAVAILABLE', 'Daily summaries are unavailable.');
  return c.json({ data: saved });
});

sessionRoutes.on(['GET','POST'], '/unsubscribe', async (c) => {
  c.header('Cache-Control','private, no-store');
  c.header('Referrer-Policy','no-referrer');
  c.header('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'");
  const key = z.string().uuid().safeParse(c.req.query('key'));
  if (!key.success) return c.text('This link is unavailable.',404);
  if (c.req.method !== 'POST') {
    // A form with no action keeps the current URL and its key. Scanners can safely preview it.
    return c.html('<!doctype html><title>Flowboard</title><form method="post"><p>Turn off daily Flowboard summaries?</p><button name="List-Unsubscribe" value="One-Click">Unsubscribe</button></form>');
  }
  const pool = getPool(c);
  if (!await summaryAvailable(pool)) return c.text('This link is unavailable.',404);
  const result = await pool.query('UPDATE daily_summary SET enabled=false, unsubscribe_key=NULL WHERE unsubscribe_key=$1',[unsubscribeHash(key.data)]);
  if (result.rowCount) return c.text('Daily email summaries are off.');
  return c.text('This link is no longer active. You can manage daily emails in Settings.');
});

// 1. GET /api/v1/session
sessionRoutes.get('/', pageAuth(() => ({
  scope: 'session',
  select: `ARRAY(SELECT row_to_json(ws) FROM (${workspaceSql.replaceAll('$1','viewer.id')}) ws) AS workspaces,
    ARRAY(SELECT row_to_json(pr) FROM (${projectSql.replaceAll('$1','viewer.id')}) pr) AS projects,
    (SELECT row_to_json(names) FROM (SELECT ${nameColumns} FROM users WHERE id=viewer.id) names) AS names,
    (${ownedActiveProjectsSql.replaceAll('$1','viewer.id')}) AS used,
    (SELECT json_build_object('projectId',a.id,'boardId',viewer.last_board_id)
      FROM accessible a WHERE a.id=viewer.last_project_id AND NOT a.archived AND
      (viewer.last_board_id IS NULL OR EXISTS (SELECT FROM readable WHERE id=viewer.last_board_id
        AND project_id=a.id AND NOT archived))) AS location`
})), async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Authentication required.');
  }

  const page = c.get("snapshot");
  const ownedWorkspaces = page ? workspaceRows(page.workspaces as Parameters<typeof workspaceRows>[0]) : await getOwnedWorkspaces(actor.id);
  const accessibleProjects = page ? projectRows(page.projects as Parameters<typeof projectRows>[0]) : await getAccessibleProjects(actor.id);
  // Re-checked on every read: a revoked, archived or deleted target comes back as null.
  const { names, lastLocation, ownedUsed } = page ? { names: nameState(page.names as Parameters<typeof nameState>[0]), lastLocation: page.location, ownedUsed: page.used } : await readSessionState(actor.id);
  const limits = limitsOf(c);

  if (liveOn(c.env as LiveBindings | undefined)) c.header(LIVE_HEADER, 'on');
  const response = getSessionResponseSchema.parse({
    data: {
      actor,
      ownedWorkspaces,
      accessibleProjects,
      limits: {
        ownedProjects: { limit: limits.ownedProjects, used: ownedUsed },
        boardsPerProject: { limit: limits.boardsPerProject },
        membersPerProject: { limit: limits.membersPerProject },
        pendingInvitationsPerProject: { limit: limits.pendingInvitesPerProject },
      },
      lastLocation,
      needsName: names.needsName,
      suggestedFirstName: names.suggestedFirstName,
      suggestedLastName: names.suggestedLastName,
      googleAccountStatus: names.googleAccountStatus,
      googleConfirmationAvailable: names.googleAccountStatus === 'unlinked' && !c.get('legacyGoogleEmailSession'),
    },
  });

  return c.json(response);
});

// 1b. PUT /api/v1/session/last-location: remember where the user is (no-op when unchanged)
sessionRoutes.put('/last-location', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Authentication required.');
  }

  const rawBody = await c.req.json();
  const input = parseOrThrow(updateLastLocationInputSchema, rawBody);
  const lastLocation = await writeLastLocation(actor.id, input.projectId, input.boardId ?? null);
  return c.json({ data: lastLocation }, 200);
});

// 2. PATCH /api/v1/session/profile (ACC-03)
sessionRoutes.patch('/profile', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Authentication required.');
  }

  // Display name only (B-9). Unknown fields, including avatarUrl, are refused with 422.
  const rawBody = await c.req.json();
  const parsed = parseOrThrow(updateProfileInputSchema, rawBody);
  const updatedActor = await updateUserProfile(actor.id, parsed);
  return c.json({ data: updatedActor }, 200);
});

// 2b. PATCH /api/v1/session/name (B-16): save the first and last name. Both are required. Saving
// again changes only the names; name_confirmed_at is set the first time. Origin and rate limits
// apply as for every write.
sessionRoutes.patch('/name', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Authentication required.');
  }

  const rawBody = await c.req.json();
  const input = parseOrThrow(saveNameInputSchema, rawBody);
  const saved = await saveUserName(actor.id, input.firstName, input.lastName);
  return c.json({
    data: { actor: saved, firstName: input.firstName, lastName: input.lastName, needsName: false },
  }, 200);
});

function clearCookie(c: Context) {
  const host = c.req.header('host') || (c.req.url ? new URL(c.req.url).hostname : undefined);
  const clearOpts = getClearSessionCookieOptions(host);

  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: clearOpts.path,
    secure: clearOpts.secure,
  });
}

// 3. POST /api/v1/session/logout
sessionRoutes.post('/logout', optionalAuthMiddleware, async (c) => {
  const sessionId = c.get('sessionId');
  if (sessionId) {
    await revokeSession(sessionId);
  }

  clearCookie(c);
  return c.body(null, 204);
});

// 3b. POST /api/v1/session/logout-everywhere: every browser session of the signed-in person, this one included.
sessionRoutes.post('/logout-everywhere', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Authentication required.');
  }
  await revokeAllSessions(actor.id);
  clearCookie(c);
  return c.body(null, 204);
});

// 3. POST /api/v1/session/dev-login
// Dev-login is strictly for non-production environments; returns 404 NOT_FOUND in production.
sessionRoutes.post('/dev-login', async (c) => {
  const workerBindings = c.env as { HYPERDRIVE?: unknown; DATABASE_URL?: string } | undefined;
  const testMode = process.env.NODE_ENV === 'test';
  const localDevelopmentMode = process.env.NODE_ENV === 'development'
    && process.env.DEV_LOGIN_ENABLED === 'true'
    && typeof process.env.DEV_LOGIN_SECRET === 'string'
    && process.env.DEV_LOGIN_SECRET.length >= 32;
  // A deployed Worker must never expose email-only session issuance. The Node
  // route is opt-in for local development and is available to synthetic tests.
  if (workerBindings?.HYPERDRIVE || workerBindings?.DATABASE_URL || (!testMode && !localDevelopmentMode)) {
    throw HttpError.notFound('Route not found.');
  }

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    throw HttpError.badRequest('Request body must be a JSON object.');
  }

  const parsed = devLoginRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw HttpError.badRequest('Invalid login payload: valid email is required.', {
      issues: parsed.error.issues,
    });
  }

  const { email, displayName } = parsed.data;

  // Prevent unauthorized impersonation of existing users in development/test
  const existingUser = await getUserByEmail(email);
  if (existingUser) {
    if (!adminSecretMatches(c.req.header('x-dev-secret'))) {
      throw HttpError.forbidden('Cannot sign in to existing account without development secret.');
    }
  }

  const name = displayName?.trim() || email.split('@')[0] || 'User';
  const { session, user } = await createDevUserAndSession(email, name);

  const host = c.req.header('host') || (c.req.url ? new URL(c.req.url).hostname : undefined);
  const cookieOpts = getSessionCookieOptions(host);

  setCookie(c, SESSION_COOKIE_NAME, session.id, {
    path: cookieOpts.path,
    httpOnly: cookieOpts.httpOnly,
    sameSite: cookieOpts.sameSite,
    secure: cookieOpts.secure,
    maxAge: cookieOpts.maxAge,
  });

  return c.json({
    data: {
      actor: user,
      session: {
        id: session.id,
        expiresAt: session.expiresAt,
      },
    },
  });
});
