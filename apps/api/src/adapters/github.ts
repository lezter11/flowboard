import { boardChanged, boardReaders, liveCheckpoint, projectChanged, projectSessions } from '../services/live.ts';
import { schemaReady } from './schema-ready.ts';
import { movesReady, moveTrigger, moveForPull } from './pr-moves.ts';
import crypto from 'node:crypto';
import type pg from 'pg';
import {
  MAX_CARD_PULL_REQUESTS,
  type CardPullRequest,
  type GithubConnection,
  type GithubDeliveryResult,
  type GithubIntegration,
  type GithubWebhookResult,
  type PullRequestState,
} from '@flowboard/contracts';
import { HttpError } from '../http/errors.ts';
import { recordActivity } from './activity.ts';
import { lockBoardAccess } from './board-grants-foundation.ts';
import { acquireWritableProjectContextLock, acquireWriteGrantLock } from './rbac.ts';
import { notifyPullRequestFinished } from '../services/card-notifications.ts';
import { cardNumbersIn, deriveSecret, newSalt, type PullRequestEvent, type WebhookKey } from '../services/github-webhook.ts';

/**
 * True once migration 0033 has run. Retried until ready, so the feature starts working
 * without a new deploy. It asks the catalog, so a missing table causes no database error.
 */
export async function githubTablesReady(db: pg.Pool | pg.ClientBase): Promise<boolean> {
  return schemaReady('github', async () => {
    const result = await db.query<{ ready: boolean }>(
      "SELECT to_regclass('project_github_connections') IS NOT NULL AS ready",
    );
    return result.rows[0]?.ready === true;
  });
}

export async function inTransaction<T>(pool: pg.Pool, run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// --- Connection management (Owner and Project Manager) ----------------------------------------

/** What the server needs for this feature. null when the Worker is not configured for it. */
export interface GithubSetup { key: WebhookKey; origin: string }

interface ConnectionRow {
  id: string;
  workspace_id: string;
  repositories: string[];
  secret_key_id: string;
  secret_set_by_name: string;
  secret_set_by_manages: boolean;
  secret_set_at: Date;
  last_delivery_at: Date | null;
  last_delivery_result: GithubDeliveryResult | null;
  version: number;
  created_at: Date;
}

async function readConnection(client: pg.ClientBase, projectId: string): Promise<ConnectionRow | undefined> {
  const result = await client.query<ConnectionRow>(
    `SELECT g.id, g.workspace_id, g.repositories, g.secret_key_id, g.secret_set_at, g.last_delivery_at, g.last_delivery_result,
            g.version, g.created_at, u.display_name AS secret_set_by_name,
            (w.owner_id = u.id OR EXISTS (
              SELECT 1 FROM project_memberships pm WHERE pm.project_id = g.project_id AND pm.user_id = u.id
                AND pm.status = 'active' AND pm.role = 'manager')) AS secret_set_by_manages
     FROM project_github_connections g
     JOIN workspaces w ON w.id = g.workspace_id
     JOIN users u ON u.id = g.secret_set_by
     WHERE g.project_id = $1 AND g.status = 'active'`,
    [projectId],
  );
  return result.rows[0];
}

function toConnection(row: ConnectionRow, setup: GithubSetup): GithubConnection {
  return {
    id: row.id,
    webhookUrl: `${setup.origin}/api/v1/webhooks/github/${row.id}`,
    repositories: row.repositories,
    needsNewSecret: row.secret_key_id !== setup.key.id,
    secretSetBy: { displayName: row.secret_set_by_name, managesProject: row.secret_set_by_manages },
    secretSetAt: row.secret_set_at.toISOString(),
    lastDelivery: row.last_delivery_at && row.last_delivery_result
      ? { at: row.last_delivery_at.toISOString(), result: row.last_delivery_result } : null,
    version: row.version,
    createdAt: row.created_at.toISOString(),
  };
}

const notFound = () => HttpError.notFound('GitHub connection not found.', 'NOT_FOUND');

/** The role check comes first, so an outsider learns nothing about whether the feature is ready. */
async function requireReady(client: pg.ClientBase, setup: GithubSetup | null): Promise<GithubSetup> {
  if (!setup || !(await githubTablesReady(client))) {
    throw HttpError.conflict('GITHUB_NOT_AVAILABLE', 'GitHub is not set up on this Flowboard yet.');
  }
  return setup;
}

export function getGithubIntegration(pool: pg.Pool, projectId: string, actorId: string, setup: GithubSetup | null): Promise<GithubIntegration> {
  return inTransaction(pool, async (client) => {
    const grant = await acquireWriteGrantLock(client, projectId, actorId, 'manager');
    if (!setup || !(await githubTablesReady(client))) return { available: false, connection: null };
    const row = await readConnection(client, projectId);
    const example = await client.query<{ card_key: string }>(
      `SELECT p.key_prefix || '-' || c.card_number::text AS card_key
       FROM projects p JOIN cards c ON c.project_id = p.id AND c.workspace_id = p.workspace_id
       JOIN boards b ON b.id = c.board_id AND b.project_id = p.id AND b.workspace_id = p.workspace_id
       WHERE p.id = $1 AND NOT b.archived AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
         AND ($2::boolean OR EXISTS (SELECT 1 FROM board_grants bg
           WHERE bg.project_id = p.id AND bg.board_id = b.id AND bg.user_id = $3))
       ORDER BY c.card_number LIMIT 1`, [projectId, grant.isOwner, actorId]);
    return { available: true, exampleCardKey: example.rows[0]?.card_key, connection: row ? toConnection(row, setup) : null };
  });
}

export function connectGithub(
  pool: pg.Pool, projectId: string, actorId: string, setup: GithubSetup | null, repositories: string[],
): Promise<{ connection: GithubConnection; secret: string }> {
  return inTransaction(pool, async (client) => {
    await acquireWriteGrantLock(client, projectId, actorId, 'manager');
    const ready = await requireReady(client, setup);
    await acquireWritableProjectContextLock(client, projectId);
    const id = `ghc_${crypto.randomUUID()}`;
    const salt = newSalt();
    // The partial unique index decides between two simultaneous requests: exactly one secret is issued.
    const inserted = await client.query<{ workspace_id: string; members: string[] }>(
      `INSERT INTO project_github_connections (id, workspace_id, project_id, secret_salt, secret_key_id, secret_set_by, created_by, repositories)
       SELECT $1, p.workspace_id, p.id, $3, $4, $5, $5, $6 FROM projects p WHERE p.id = $2
       ON CONFLICT (project_id) WHERE status = 'active' DO NOTHING
       RETURNING workspace_id, ${projectSessions('project_github_connections.project_id', true)}`,
      [id, projectId, salt, ready.key.id, actorId, repositories],
    );
    if (!inserted.rows[0]) {
      throw HttpError.conflict('GITHUB_ALREADY_CONNECTED', 'This project is already connected to GitHub.');
    }
    projectChanged([projectId], inserted.rows[0].members);
    await recordActivity(client, {
      workspaceId: inserted.rows[0].workspace_id, projectId, actorId, visibilityScope: 'project', action: 'github_connected',
    });
    const row = await readConnection(client, projectId);
    return { connection: toConnection(row!, ready), secret: deriveSecret(ready.key, id, salt) };
  });
}

/** The old secret stops working at once. A repeated or stale request is refused by the version. */
export function rotateGithubSecret(
  pool: pg.Pool, projectId: string, connectionId: string, actorId: string, setup: GithubSetup | null, expectedVersion: number,
): Promise<{ connection: GithubConnection; secret: string }> {
  return inTransaction(pool, async (client) => {
    await acquireWriteGrantLock(client, projectId, actorId, 'manager');
    const ready = await requireReady(client, setup);
    await acquireWritableProjectContextLock(client, projectId);
    const current = await client.query<{ version: number; workspace_id: string }>(
      `SELECT version, workspace_id FROM project_github_connections
       WHERE id = $1 AND project_id = $2 AND status = 'active' FOR UPDATE`, [connectionId, projectId]);
    if (!current.rows[0]) throw notFound();
    if (current.rows[0].version !== expectedVersion) {
      throw HttpError.conflict('STALE_VERSION', 'The GitHub connection changed. Refresh and try again.', {
        currentVersion: current.rows[0].version, expectedVersion,
      });
    }
    const salt = newSalt();
    const replaced = await client.query<{ members: string[] }>(
      `UPDATE project_github_connections SET secret_salt = $2, secret_key_id = $3, secret_set_by = $4,
         secret_set_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1
       RETURNING ${projectSessions('project_github_connections.project_id', true)}`,
      [connectionId, salt, ready.key.id, actorId]);
    projectChanged([projectId], replaced.rows[0]!.members);
    await recordActivity(client, {
      workspaceId: current.rows[0].workspace_id, projectId, actorId, visibilityScope: 'project', action: 'github_secret_replaced',
    });
    const row = await readConnection(client, projectId);
    return { connection: toConnection(row!, ready), secret: deriveSecret(ready.key, connectionId, salt) };
  });
}

/** Allowed in an archived project too: taking access away must always be possible. Repeating it is safe. */
export function disconnectGithub(pool: pg.Pool, projectId: string, connectionId: string, actorId: string): Promise<void> {
  return inTransaction(pool, async (client) => {
    await acquireWriteGrantLock(client, projectId, actorId, 'manager');
    if (!(await githubTablesReady(client))) throw notFound();
    await client.query('SELECT id FROM projects WHERE id = $1 FOR SHARE', [projectId]);
    const current = await client.query<{ status: string; workspace_id: string }>(
      'SELECT status, workspace_id FROM project_github_connections WHERE id = $1 AND project_id = $2 FOR UPDATE',
      [connectionId, projectId]);
    if (!current.rows[0]) throw notFound();
    if (current.rows[0].status !== 'active') return;
    const disconnected = await client.query<{ members: string[] }>(
      `UPDATE project_github_connections SET status = 'disconnected', secret_salt = NULL, secret_key_id = NULL,
         disconnected_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1
       RETURNING ${projectSessions('project_github_connections.project_id', true)}`, [connectionId]);
    projectChanged([projectId], disconnected.rows[0]!.members);
    await recordActivity(client, {
      workspaceId: current.rows[0].workspace_id, projectId, actorId, visibilityScope: 'project', action: 'github_disconnected',
    });
  });
}

// --- Reading a card's pull requests -----------------------------------------------------------

/** Same access as the card itself: current project membership and a grant for the card's board. */
export function listCardPullRequests(pool: pg.Pool, cardId: string, actorId: string): Promise<{ data: CardPullRequest[]; connected: boolean; undoMove?: { columnId:string; number:number; version:number; boardVersion:number } }> {
  return inTransaction(pool, async (client) => {
    const missing = () => HttpError.notFound('Card not found.', 'NOT_FOUND');
    const lookup = await client.query<{ board_id: string }>("SELECT board_id FROM cards WHERE id = $1 AND state = 'active'", [cardId]);
    if (!lookup.rows[0]) throw missing();
    const boardId = lookup.rows[0].board_id;
    const access = await lockBoardAccess(client, boardId, actorId).catch((error: unknown) => {
      if (error instanceof HttpError && error.status === 404) throw missing();
      throw error;
    });
    const card = await client.query(
      `SELECT id FROM cards WHERE id = $1 AND board_id = $2 AND project_id = $3 AND workspace_id = $4 AND state = 'active' FOR SHARE`,
      [cardId, boardId, access.projectId, access.workspaceId]);
    if (!card.rows[0]) throw missing();
    if (!(await githubTablesReady(client))) return { data: [], connected: false };
    const result = await client.query<{
      id: string; repository: string; number: number; url: string; title: string;
      state: PullRequestState; author_login: string | null; github_updated_at: Date;
    }>(
      `SELECT pr.id, pr.repository, pr.number, pr.url, pr.title, pr.state, pr.author_login, pr.github_updated_at
       FROM card_pull_requests cp JOIN github_pull_requests pr
         ON pr.id = cp.pull_request_id AND pr.project_id = cp.project_id AND pr.workspace_id = cp.workspace_id
       WHERE cp.card_id = $1 AND cp.project_id = $2
       ORDER BY pr.github_updated_at DESC, pr.id LIMIT ${MAX_CARD_PULL_REQUESTS}`,
      [cardId, access.projectId]);
    const connected = (await client.query(
      "SELECT 1 FROM project_github_connections WHERE project_id = $1 AND workspace_id = $2 AND status = 'active'",
      [access.projectId, access.workspaceId])).rows.length > 0;
    const latest = access.role !== 'viewer' ? (await client.query(
      `SELECT a.safe_changes,b.structure_version,c.version FROM cards c JOIN boards b ON b.id=c.board_id
       JOIN LATERAL (SELECT safe_changes FROM activity_log WHERE card_id=c.id AND action='card_moved'
         ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
       JOIN columns original ON original.id=a.safe_changes->>'fromColumnId' AND original.board_id=b.id AND original.deleted_at IS NULL
       JOIN projects p ON p.id=b.project_id
       WHERE c.id=$1 AND NOT b.archived AND NOT p.archived AND c.duplicate_of_card_id IS NULL`, [cardId])).rows[0] : null;
    const changes = latest?.safe_changes;
    const undoMove = changes?.source?.type === 'github' && changes.moveVersion === latest.version
      ? { columnId:changes.fromColumnId, number:changes.pullRequestNumber, version:latest.version, boardVersion:latest.structure_version } : undefined;
    return { connected, ...(undoMove ? { undoMove } : {}), data: result.rows.map((row) => ({
      id: row.id, repository: row.repository, number: row.number, url: row.url, title: row.title,
      state: row.state, authorLogin: row.author_login, updatedAt: row.github_updated_at.toISOString(),
    })) };
  });
}

// --- Receiving deliveries ---------------------------------------------------------------------

export interface WebhookConnection {
  id: string;
  workspaceId: string;
  projectId: string;
  salt: string;
  keyId: string;
  repositories: string[];
  createdBy: string;
}

export async function findWebhookConnection(pool: pg.Pool, connectionId: string): Promise<WebhookConnection | null> {
  if (!(await githubTablesReady(pool))) return null;
  const result = await pool.query<{
    id: string; workspace_id: string; project_id: string; secret_salt: string; secret_key_id: string; repositories: string[]; created_by: string;
  }>(
    `SELECT id, workspace_id, project_id, secret_salt, secret_key_id, repositories, created_by
     FROM project_github_connections WHERE id = $1 AND status = 'active'`, [connectionId]);
  const row = result.rows[0];
  return row ? {
    id: row.id, workspaceId: row.workspace_id, projectId: row.project_id, salt: row.secret_salt, keyId: row.secret_key_id,
    repositories: row.repositories, createdBy: row.created_by,
  } : null;
}

/** Shown in Settings so people can see that GitHub reaches Flowboard. Skipped if the secret has just changed. */
export async function noteDelivery(db: pg.Pool | pg.ClientBase, connection: WebhookConnection, result: GithubDeliveryResult): Promise<void> {
  await db.query(
    `UPDATE project_github_connections SET last_delivery_at = NOW(), last_delivery_result = $3
     WHERE id = $1 AND status = 'active' AND secret_salt = $2`, [connection.id, connection.salt, result]);
}

export interface VerifiedDelivery { deliveryId: string; bodySha256: string; event: PullRequestEvent }

const FINISHED: Partial<Record<PullRequestState, string>> = { merged: 'pull_request_merged', closed: 'pull_request_closed' };

/** What to write on one card, or null when nothing people care about changed. */
export function activityFor(action: string, previous: PullRequestState | null, next: PullRequestState): string | null {
  if (previous === null) return FINISHED[next] ?? (action === 'opened' ? 'pull_request_opened' : 'pull_request_linked');
  if (previous === next) return null;
  if (FINISHED[next]) return FINISHED[next]!;
  return FINISHED[previous] ? 'pull_request_reopened' : null;
}

/**
 * Deliveries can arrive out of order, and GitHub's time has whole seconds only. An older one is old news. A
 * merge is final. In the same second as a close, only GitHub's own 'reopened' event opens the pull request
 * again: an edit that was sent just before the close still says "open".
 */
export function isOldNews(event: Pick<PullRequestEvent, 'action' | 'state' | 'updatedAt'>, known: { state: PullRequestState; github_updated_at: Date }): boolean {
  if (event.updatedAt < known.github_updated_at) return true;
  if (known.state === 'merged') return event.state !== 'merged';
  return known.state === 'closed' && (event.state === 'open' || event.state === 'draft')
    && event.action !== 'reopened' && event.updatedAt.getTime() === known.github_updated_at.getTime();
}

/**
 * Applies one verified pull_request delivery. The links, notifications and delivery receipt commit or
 * rolls back together, so a failed delivery can be sent again from GitHub and is then processed.
 * Optional moves start only after this transaction commits.
 * Lock order: project, connection (one delivery per project at a time), boards, cards, pull request.
 * null means the connection was removed or got a new secret after the signature check.
 */
export async function applyPullRequest(pool: pg.Pool, connection: WebhookConnection, delivery: VerifiedDelivery): Promise<GithubWebhookResult | null> {
  // GitHub never resends by itself, so a lost race with someone's edit is tried again here. Each try is a
  // whole new transaction. A try waits at most 1.5 s for a lock and none starts after 3 s, which keeps
  // the answer well inside the 8 s limit.
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      const moves: PendingMove[] = [];
      const result = await applyOnce(pool, connection, delivery, moves);
      // No permission lock is taken while the delivery holds the connection or cards.
      // Each candidate starts fresh so it cannot inherit locks from another manager.
      for (const move of moves) {
        if (Date.now() - started > 6500) break;
        try {
          await inTransaction(pool, async client => {
            await client.query("SET LOCAL statement_timeout = '1000ms'; SET LOCAL lock_timeout = '500ms'");
            const discard = liveCheckpoint();
            await client.query('SAVEPOINT auto_move');
            try {
              await moveForPull(client, move.card, move.board, connection.projectId, move.trigger,
                delivery.event, move.pullId, move.revision);
            } catch (error) {
              discard();
              await client.query('ROLLBACK TO SAVEPOINT auto_move');
              if (!(error instanceof HttpError && [403,404,409,422].includes(error.status))) throw error;
            }
          });
        } catch (error) {
          // The link and receipt are durable even if the optional move times out.
          const sqlState = (error as { code?: unknown } | null)?.code;
          const code = typeof sqlState === 'string' && /^[0-9A-Z]{5}$/.test(sqlState)
            ? sqlState
            : error instanceof Error ? error.name : 'unknown';
          console.warn(JSON.stringify({ event: 'github_move_skipped', code }));
        }
      }
      return result;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if ((code !== '40P01' && code !== '55P03') || attempt >= MAX_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * attempt + Math.random() * 120 * attempt));
      if (Date.now() - started > RETRY_WINDOW_MS) throw error;
    }
  }
}

const MAX_ATTEMPTS = 4;
const RETRY_WINDOW_MS = 3_000;

type PendingMove = { card:string; board:string; trigger:'opened'|'merged'; pullId:string; revision:string };

function applyOnce(pool: pg.Pool, connection: WebhookConnection, delivery: VerifiedDelivery, moves: PendingMove[]): Promise<GithubWebhookResult | null> {
  const { event } = delivery;
  return inTransaction(pool, async (client) => {
    // GitHub gives up after 10 seconds. Fail early and clearly instead.
    await client.query("SET LOCAL statement_timeout = '3000ms'; SET LOCAL lock_timeout = '1500ms'");
    const project = await client.query<{ archived: boolean; key_prefix: string }>(
      'SELECT archived, key_prefix FROM projects WHERE id = $1 AND workspace_id = $2 FOR SHARE',
      [connection.projectId, connection.workspaceId]);
    const live = await client.query(
      "SELECT id FROM project_github_connections WHERE id = $1 AND status = 'active' AND secret_salt = $2 FOR UPDATE",
      [connection.id, connection.salt]);
    if (!project.rows[0] || !live.rows[0]) return null;

    // The connection row is locked, so nobody else can add this receipt meanwhile. It is written only when a
    // card was reached (below): a delivery that was ignored can be sent again once the reason is gone.
    const receipt = [connection.id, delivery.deliveryId, delivery.bodySha256];
    const seen = await client.query(
      'SELECT 1 FROM github_webhook_deliveries WHERE connection_id = $1 AND (delivery_id = $2 OR body_sha256 = $3)', receipt);
    if (seen.rowCount) return 'duplicate';

    const finish = async (result: GithubDeliveryResult, answer: GithubWebhookResult) => {
      await noteDelivery(client, connection, result);
      return answer;
    };
    if (project.rows[0].archived) return finish('project_archived', 'ignored');
    if (connection.repositories.length > 0 && !connection.repositories.includes(event.repository.toLowerCase())) {
      return finish('repository_not_listed', 'ignored');
    }
    const known = await client.query<{ id: string; state: PullRequestState; github_updated_at: Date }>(
      'SELECT id, state, github_updated_at FROM github_pull_requests WHERE project_id = $1 AND repository_id = $2 AND number = $3',
      [connection.projectId, event.repositoryId, event.number]);
    const pr = known.rows[0];
    // A pull request that is already here still gets its news, for example after its repository became public.
    if (event.fromPublicFork && !pr) return finish('public_fork', 'ignored');
    if (pr && isOldNews(event, pr)) return finish('updated', 'ignored');

    const numbers = cardNumbersIn(event.keySources, project.rows[0].key_prefix);
    const scope = await client.query<{ id: string; board_id: string }>(
      `SELECT c.id, c.board_id FROM cards c WHERE c.project_id = $1 AND c.workspace_id = $2
         AND (c.card_number = ANY($3::bigint[]) OR EXISTS (
           SELECT 1 FROM card_pull_requests cp WHERE cp.card_id = c.id AND cp.pull_request_id = $4))`,
      [connection.projectId, connection.workspaceId, numbers, pr?.id ?? null]);
    const ids = scope.rows.map((row) => row.id);
    await client.query('SELECT id FROM boards WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE', [scope.rows.map((row) => row.board_id)]);
    await client.query('SELECT id FROM cards WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE', [ids]);
    // Read again under the locks: only open cards on open boards may be linked, alerted or logged.
    const cards = await client.query<{
      id: string; board_id: string; title: string; mentioned: boolean; linked: boolean; open: boolean;
    }>(
      `SELECT c.id, c.board_id, c.title, c.card_number = ANY($2::bigint[]) AS mentioned,
              EXISTS (SELECT 1 FROM card_pull_requests cp WHERE cp.card_id = c.id AND cp.pull_request_id = $3) AS linked,
              (c.state = 'active' AND c.duplicate_of_card_id IS NULL AND NOT b.archived) AS open
       FROM cards c JOIN boards b ON b.id = c.board_id WHERE c.id = ANY($1::text[]) ORDER BY c.id`,
      [ids, numbers, pr?.id ?? null]);
    // A public fork may update the cards it is on, never reach new ones.
    const targets = cards.rows.filter((card) => card.mentioned && card.open && (card.linked || !event.fromPublicFork));
    if (!pr && targets.length === 0) return finish('no_card', 'ignored');

    const pullRequestId = pr?.id ?? `ghp_${crypto.randomUUID()}`;
    await client.query(
      `INSERT INTO github_pull_requests (id, workspace_id, project_id, repository_id, repository, number, url, title, state, author_login, github_updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (project_id, repository_id, number) DO UPDATE SET repository = EXCLUDED.repository, url = EXCLUDED.url,
         title = EXCLUDED.title, state = EXCLUDED.state, author_login = EXCLUDED.author_login,
         github_updated_at = EXCLUDED.github_updated_at, updated_at = NOW()`,
      [pullRequestId, connection.workspaceId, connection.projectId, event.repositoryId, event.repository, event.number,
        event.url, event.title, event.state, event.authorLogin, event.updatedAt]);

    // A key taken out of the branch, title and description takes the link away (a corrected typing mistake).
    const dropped = cards.rows.filter((card) => card.linked && !card.mentioned).map((card) => card.id);
    if (dropped.length > 0) {
      await client.query('DELETE FROM card_pull_requests WHERE pull_request_id = $1 AND card_id = ANY($2::text[])', [pullRequestId, dropped]);
    }
    const trigger = moveTrigger(event, pr?.state);
    // Snapshot only existing rules. A rule configured after delivery must not
    // retroactively authorize a move. Isolate even a concurrent REVOKE here.
    if (trigger && targets.length) {
      const discard = liveCheckpoint();
      await client.query('SAVEPOINT move_rules');
      try {
        if (await movesReady(client)) {
          const rules = await client.query<{board_id:string; revision:string}>(
            `SELECT board_id,revision FROM board_pr_moves WHERE board_id=ANY($1::text[])
             AND ${trigger === 'opened' ? 'opened' : 'merged'} IS NOT NULL`,
            [targets.map(card => card.board_id)]);
          for (const card of targets) {
            const rule = rules.rows.find(row => row.board_id === card.board_id);
            if (rule) moves.push({ card:card.id, board:card.board_id, trigger, pullId:pullRequestId, revision:rule.revision });
          }
        }
      } catch {
        discard();
        await client.query('ROLLBACK TO SAVEPOINT move_rules');
        moves.length = 0;
        console.warn('GitHub move settings unavailable');
      }
      await client.query('RELEASE SAVEPOINT move_rules');
    }
    for (const card of targets) {
      if (!card.linked) {
        await client.query(
          `INSERT INTO card_pull_requests (card_id, pull_request_id, project_id, workspace_id) VALUES ($1, $2, $3, $4)`,
          [card.id, pullRequestId, connection.projectId, connection.workspaceId]);
      }
      const action = activityFor(event.action, card.linked ? pr!.state : null, event.state);
      if (!action) continue;
      // No pull request title here: the card's own list is the only place that shows it.
      await recordActivity(client, {
        workspaceId: connection.workspaceId, projectId: connection.projectId, boardId: card.board_id, cardId: card.id,
        actorId: connection.createdBy, action, source: { type: 'github' },
        safeChanges: { number: event.number, repository: event.repository },
      });
      if (event.state === 'merged' || event.state === 'closed') {
        await notifyPullRequestFinished(client, {
          id: card.id, workspace_id: connection.workspaceId, project_id: connection.projectId, board_id: card.board_id, title: card.title,
        }, { id: pullRequestId, number: event.number, state: event.state, updatedAt: event.updatedAt });
      }
    }
    // Invalidate cached continuation pages when a link or its displayed state changes.
    const affectedBoards = [...new Set(cards.rows.filter((card) => card.linked || targets.includes(card)).map((card) => card.board_id))];
    if (affectedBoards.length) {
      const touched = await client.query<{ id: string; readers: string[] }>(
        `UPDATE boards SET snapshot_version = snapshot_version + 1
         WHERE id = ANY($1::text[]) AND project_id = $2 AND workspace_id = $3
         RETURNING id, ${boardReaders('boardWrite')}`, [affectedBoards, connection.projectId, connection.workspaceId]);
      for (const row of touched.rows) boardChanged(row.id, row.readers);
    }
    if (targets.length === 0) return finish('no_card', 'processed');
    await client.query('INSERT INTO github_webhook_deliveries (connection_id, delivery_id, body_sha256) VALUES ($1, $2, $3)', receipt);
    return finish('updated', 'processed');
  });
}

// --- Retention (scheduled job) ----------------------------------------------------------------

/** GitHub allows a manual redelivery for 3 days. Thirty leaves a wide margin and keeps the table small. */
export const GITHUB_RETENTION_DAYS = 30;

/** Bounded per run. Does nothing at all before migration 0033. */
export async function cleanupGithubRecords(pool: pg.Pool, options: { batchSize?: number } = {}): Promise<{ deliveries: number; connections: number; pullRequests: number }> {
  if (!(await githubTablesReady(pool))) return { deliveries: 0, connections: 0, pullRequests: 0 };
  const limit = Math.min(Math.max(options.batchSize ?? 1000, 1), 5000);
  const deliveries = await pool.query(
    `DELETE FROM github_webhook_deliveries WHERE (connection_id, delivery_id) IN (
       SELECT connection_id, delivery_id FROM github_webhook_deliveries
       WHERE received_at < NOW() - make_interval(days => $1) ORDER BY received_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, [GITHUB_RETENTION_DAYS, limit]);
  const connections = await pool.query(
    `DELETE FROM project_github_connections WHERE id IN (
       SELECT id FROM project_github_connections WHERE status = 'disconnected' AND disconnected_at < NOW() - make_interval(days => $1)
       ORDER BY disconnected_at LIMIT 100 FOR UPDATE SKIP LOCKED)`, [GITHUB_RETENTION_DAYS]);
  // A pull request that no card mentions any more is not shown anywhere, so its title should not stay.
  const pullRequests = await pool.query(
    `DELETE FROM github_pull_requests WHERE id IN (
       SELECT pr.id FROM github_pull_requests pr WHERE pr.updated_at < NOW() - make_interval(days => $1)
         AND NOT EXISTS (SELECT 1 FROM card_pull_requests cp WHERE cp.pull_request_id = pr.id)
       ORDER BY pr.updated_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, [GITHUB_RETENTION_DAYS, limit]);
  return { deliveries: deliveries.rowCount ?? 0, connections: connections.rowCount ?? 0, pullRequests: pullRequests.rowCount ?? 0 };
}
