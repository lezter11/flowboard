import { changed, projectSessions, activeSessions } from '../services/live.ts';
import { ownedActiveProjectsSql } from './quotas.ts';
import { resolveLastLocation } from './last-location.ts';
import { HttpError } from '../http/errors.ts';
import crypto from 'node:crypto';
import type pg from 'pg';
import { getPool } from './postgres.ts';
import { normalizeNamePart, type SessionActor } from '@flowboard/contracts';

export interface SessionRecord {
  id: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
}

export interface SessionWithUser {
  session: SessionRecord;
  user: SessionActor;
}

export interface SessionCookieOptions {
  path: string;
  httpOnly: boolean;
  sameSite: 'Lax';
  secure: boolean;
  maxAge: number;
}

export interface ClearSessionCookieOptions {
  path: string;
  httpOnly: boolean;
  sameSite: 'Lax';
  secure: boolean;
  maxAge: number;
}

export function isLocalhost(hostOrHostname?: string): boolean {
  if (!hostOrHostname) {
    return process.env.NODE_ENV !== 'production';
  }
  let host = hostOrHostname;
  if (host.includes('://')) {
    try {
      host = new URL(host).hostname;
    } catch {
      // ignore
    }
  }
  if (host.startsWith('[')) {
    const endBracket = host.indexOf(']');
    if (endBracket !== -1) {
      host = host.substring(1, endBracket);
      return host === '::1';
    }
  }
  const [hostnamePart = ''] = host.split(':');
  const hostname = hostnamePart.toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

export function getSessionCookieOptions(hostOrHostname?: string): SessionCookieOptions {
  const local = isLocalhost(hostOrHostname);
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: !local,
    maxAge: 7 * 24 * 3600,
  };
}

export function getClearSessionCookieOptions(hostOrHostname?: string): ClearSessionCookieOptions {
  const local = isLocalhost(hostOrHostname);
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: !local,
    maxAge: 0,
  };
}

export async function getUserByEmail(
  email: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionActor | null> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<{
    id: string;
    email: string;
    display_name: string;
    avatar_url: string | null;
  }>(
    `SELECT id, email, display_name, avatar_url
     FROM users
     WHERE email = $1`,
    [email],
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url ?? null,
  };
}

export function hashSessionToken(token: string): string {
  const hash = crypto.createHash('sha256');
  if (isLegacyGoogleEmailSession(token)) hash.update('flowboard:legacy-google-session:v1\0');
  return hash.update(token).digest('hex');
}

const LEGACY_GOOGLE_SESSION_PREFIX = 'legacy_google_';

/** Caller owns the transaction. Serialize email-only credential issuance with the binding UPDATE,
 * before taking other row locks. The database trigger revokes credentials issued before binding. */
export async function lockUnconfirmedGoogleAccount(client: pg.ClientBase, userId: string): Promise<boolean> {
  const result = await client.query(
    "SELECT 1 FROM users WHERE id = $1 AND (to_jsonb(users)->>'suspended_at') IS NULL AND google_subject IS NULL FOR NO KEY UPDATE", [userId],
  );
  return result.rowCount === 1;
}

export function isLegacyGoogleEmailSession(token: string): boolean {
  return token.startsWith(LEGACY_GOOGLE_SESSION_PREFIX);
}

export async function createSession(
  userId: string,
  ttlHours = 24 * 7,
  clientOrPool?: pg.Pool | pg.ClientBase,
  legacyGoogleEmail = false,
): Promise<SessionRecord> {
  const pool = clientOrPool ?? getPool();
  // Older application builds cannot look up the separate digest used for email-only sessions.
  const randomToken = crypto.randomBytes(32).toString('hex');
  const rawToken = legacyGoogleEmail ? LEGACY_GOOGLE_SESSION_PREFIX + randomToken : randomToken;
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);

  const res = await pool.query<{
    id: string;
    user_id: string;
    expires_at: Date;
    created_at: Date;
  }>(
    `INSERT INTO sessions (id, user_id, expires_at, created_at)
     SELECT $1, $2, $3, $4 FROM users
     WHERE id = $2 AND (to_jsonb(users)->>'suspended_at') IS NULL AND email NOT LIKE 'deleted-%@deleted.invalid'
     FOR KEY SHARE
     RETURNING id, user_id, expires_at, created_at`,
    [tokenHash, userId, expiresAt.toISOString(), now.toISOString()],
  );

  const row = res.rows[0];
  if (!row) {
    throw HttpError.unauthorized('Account unavailable.');
  }

  changed('users', userId);
  return {
    id: rawToken,
    userId: row.user_id,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

// Keep the sign-in rules identical for ordinary reads and the combined change check.
export function sessionFrom(token: string): string {
  const legacyEmail = isLegacyGoogleEmailSession(token);
  return `FROM sessions s
     JOIN users u ON s.user_id = u.id
     WHERE s.id = $1 AND s.expires_at > NOW() AND (to_jsonb(u)->>'suspended_at') IS NULL
       ${legacyEmail ? 'AND u.google_subject IS NULL' : ''}`;
}

export async function getSessionWithUser(
  sessionIdOrToken: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionWithUser | null> {
  const pool = clientOrPool ?? getPool();
  const tokenHash = hashSessionToken(sessionIdOrToken);
  const res = await pool.query<{
    session_id: string;
    user_id: string;
    expires_at: Date;
    session_created_at: Date;
    email: string;
    display_name: string;
    avatar_url: string | null;
  }>(
    `SELECT 
       s.id AS session_id,
       s.user_id,
       s.expires_at,
       s.created_at AS session_created_at,
       u.email,
       u.display_name,
       u.avatar_url
     ${sessionFrom(sessionIdOrToken)}`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  return {
    session: {
      id: row.session_id,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.session_created_at).toISOString(),
    },
    user: {
      id: row.user_id,
      email: row.email,
      displayName: row.display_name,
      avatarUrl: row.avatar_url ?? null,
    },
  };
}

/** Revokes by the stored session id (the token hash). Callers pass c.get('sessionId'), never the raw cookie. */
export async function revokeSession(
  storedSessionId: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<void> {
  const pool = clientOrPool ?? getPool();
  await pool.query('DELETE FROM sessions WHERE id = $1', [storedSessionId]);
  changed('sessions', storedSessionId);
}

/** Ends every browser session of one person. Connected apps and access tokens have their own switches. */
export async function revokeAllSessions(userId: string, clientOrPool?: pg.Pool | pg.ClientBase): Promise<void> {
  await (clientOrPool ?? getPool()).query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  changed('users', userId);
}

export async function createDevUserAndSession(
  email: string,
  displayName: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionWithUser> {
  const pool = clientOrPool ?? getPool();
  const now = new Date().toISOString();
  const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;

  // Dev and test sign-in is a local fixture, so its names count as confirmed (B-16). Google sign-in
  // never does: see routes/google-auth.ts.
  const [first, ...rest] = displayName.trim().split(/\s+/);
  const firstName = normalizeNamePart(first ?? '') ?? 'User';
  const lastName = normalizeNamePart(rest.join(' ')) ?? firstName;
  const userRes = await pool.query<{
    id: string;
    email: string;
    display_name: string;
    avatar_url: string | null;
  }>(
    `INSERT INTO users (id, email, display_name, avatar_url, created_at, updated_at, first_name, last_name, name_confirmed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $5)
     ON CONFLICT (email) DO UPDATE SET
       display_name = COALESCE(NULLIF(TRIM(users.display_name), ''), EXCLUDED.display_name),
       updated_at = EXCLUDED.updated_at
     RETURNING id, email, display_name, avatar_url`,
    [userId, email, displayName, null, now, now, firstName, lastName],
  );

  const userRow = userRes.rows[0];
  if (!userRow) {
    throw new Error('Failed to create or update user');
  }

  const session = await createSession(userRow.id, 24 * 7, pool);

  return {
    session,
    user: {
      id: userRow.id,
      email: userRow.email,
      displayName: userRow.display_name,
      avatarUrl: userRow.avatar_url ?? null,
    },
  };
}

/** An account removed while this request waited keeps its "Deleted person" name (scripts/remove-account.mjs). The row is re-read after the wait. */
const NOT_REMOVED = "(to_jsonb(users)->>'suspended_at') IS NULL AND email NOT LIKE 'deleted-%@deleted.invalid'";

// A display name appears in the project's people list and in board snapshots.
export const profileSessions = () => projectSessions(`
  SELECT project_id FROM project_memberships WHERE user_id=users.id
  UNION SELECT p.id FROM projects p JOIN workspaces w ON w.id=p.workspace_id WHERE w.owner_id=users.id
`);

export async function updateUserProfile(
  userId: string,
  input: { displayName: string },
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionActor> {
  const pool = clientOrPool ?? getPool();
  // Users can edit the display name. Google sign-in preserves a saved name and updates
  // the provider-managed email and avatar.
  const fields = ['display_name = $1', 'updated_at = NOW()'];
  const values: unknown[] = [input.displayName.trim()];
  const idx = 2;
  values.push(userId);

  const res = await pool.query<{
    id: string;
    email: string;
    display_name: string;
    avatar_url: string | null;
    members: string[];
    recipient: string[];
  }>(
    `UPDATE users
     SET ${fields.join(', ')}
     WHERE id = $${idx} AND ${NOT_REMOVED}
     RETURNING id, email, display_name, avatar_url, ${profileSessions()}, ${activeSessions('users.id', 'recipient')}`,
    values,
  );

  const row = res.rows[0];
  if (!row) throw HttpError.unauthorized('Invalid or missing authentication session.');
  changed('notifySessions', ...row.recipient, ...row.members);

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url ?? null,
  };
}

export interface NameState {
  needsName: boolean;
  suggestedFirstName: string | null;
  suggestedLastName: string | null;
  googleAccountStatus: 'linked' | 'unlinked' | 'email_conflict';
}

/**
 * Name confirmation, optional Google suggestions, and the account's Google binding status.
 * Suggestions are returned only while name_confirmed_at is null.
 */
export async function readNameState(userId: string, clientOrPool?: pg.Pool | pg.ClientBase): Promise<NameState> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<NameRow>(`SELECT ${nameColumns} FROM users WHERE id = $1`, [userId]);
  return nameState(res.rows[0]);
}

type NameRow = {
  first_name: string | null;
  last_name: string | null;
  name_confirmed_at: Date | null;
  google_linked: boolean;
  google_email_conflict: boolean;
};

export const nameColumns = 'first_name, last_name, name_confirmed_at, google_subject IS NOT NULL AS google_linked, google_email_conflict';

export async function readSessionState(userId: string, clientOrPool?: pg.Pool | pg.ClientBase) {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<NameRow & {
    last_project_id: string | null;
    last_board_id: string | null;
    owned_used: number;
  }>(
    `SELECT ${nameColumns}, last_project_id, last_board_id, (${ownedActiveProjectsSql}) AS owned_used
     FROM users WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  const lastLocation = await resolveLastLocation(pool, userId, row);
  return { names: nameState(row), lastLocation, ownedUsed: row?.owned_used ?? 0 };
}

export function nameState(row: NameRow | undefined): NameState {
  const confirmed = row?.name_confirmed_at != null;
  return {
    needsName: !confirmed,
    suggestedFirstName: confirmed ? null : (row?.first_name ?? null),
    suggestedLastName: confirmed ? null : (row?.last_name ?? null),
    googleAccountStatus: row?.google_email_conflict ? 'email_conflict' : (row?.google_linked ? 'linked' : 'unlinked'),
  };
}

/**
 * Saves the user's first and last name (B-16). display_name becomes 'First Last'. name_confirmed_at
 * is set the first time and kept after, so saving again changes only the names.
 */
export async function saveUserName(
  userId: string,
  firstName: string,
  lastName: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionActor> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<{ id: string; email: string; display_name: string; avatar_url: string | null; members: string[]; recipient: string[] }>(
    `UPDATE users
     SET first_name = $2,
         last_name = $3,
         display_name = $4,
         name_confirmed_at = COALESCE(name_confirmed_at, NOW()),
         updated_at = NOW()
     WHERE id = $1 AND ${NOT_REMOVED}
     RETURNING id, email, display_name, avatar_url, ${profileSessions()}, ${activeSessions('users.id', 'recipient')}`,
    [userId, firstName, lastName, `${firstName} ${lastName}`],
  );
  const row = res.rows[0];
  if (!row) throw HttpError.unauthorized('Invalid or missing authentication session.');
  changed('notifySessions', ...row.recipient, ...row.members);
  return { id: row.id, email: row.email, displayName: row.display_name, avatarUrl: row.avatar_url ?? null };
}
