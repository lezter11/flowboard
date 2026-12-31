import { withSchemaCache, invalidateSchemaOnError } from '../../adapters/schema-ready.ts';
import { getPool } from '../../adapters/postgres.ts';
import { acquireSaveLock, assertWritableSave } from '../../adapters/rbac.ts';
import type { Context, Next } from 'hono';
import type pg from 'pg';
import type { TokenScope } from '@flowboard/contracts';
import { sha256 } from '../../adapters/idempotency.ts';
import { lockPersonalAccessToken } from '../../adapters/tokens.ts';
import { lockHostedOAuthCredential } from '../../adapters/hosted-oauth.ts';
import { HttpError } from '../errors.ts';

interface LockOptions {
  hideProjectMismatch?: boolean;
  requireProject?: boolean;
}

/** Lock the credential row for the duration of a read or write transaction. */
export async function lockMachineCredential(
  c: Context,
  client: pg.ClientBase,
  projectId: string | null,
  requiredScope: TokenScope,
  options?: LockOptions,
): Promise<{ tokenId: string; oauth: boolean } | null> {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized('Invalid actor.');
  if (c.get('authType') !== 'token') return null;
  const tokenId = c.get('tokenId');
  const oauth = c.get('machineCredentialKind') === 'mcp_oauth';
  if (!tokenId) throw HttpError.unauthorized('Invalid credential.');
  // Google confirmation locks the user before revoking credentials.
  await client.query('SELECT id FROM users WHERE id = $1 FOR KEY SHARE', [actor.id]);
  if (oauth) {
    const accessTokenId = c.get('oauthAccessTokenId');
    const resource = c.get('oauthResource');
    if (!accessTokenId || !resource) throw HttpError.unauthorized('Invalid MCP credential.');
    await lockHostedOAuthCredential(client, {
      connectionId: tokenId, accessTokenId, userId: actor.id, projectId,
      requiredScope, resource,
      ...(options?.hideProjectMismatch ? { hideProjectMismatch: true } : {}),
    });
  } else {
    // Keep this credential's authorization stable until the transaction commits
    // or rolls back. Revocation must take the conflicting row lock.
    if (!projectId) throw HttpError.forbidden('Choose a project.');
    await lockPersonalAccessToken(client, {
      tokenId, userId: actor.id, projectId, requiredScope,
      ...(options?.requireProject ? { requireProject: true } : {}),
      ...(options?.hideProjectMismatch ? { hideProjectMismatch: true } : {}),
    });
  }
  return { tokenId, oauth };
}

/** Keep the grant stable until the mutation, activity and retry receipt commit together. */
export async function lockMachineWrite(
  c: Context,
  client: pg.ClientBase,
  projectId: string | undefined,
  idempotencyKey: string,
  requiredScope: 'cards:create' | 'cards:change',
  options?: LockOptions,
) {
  const locked = await lockMachineCredential(c, client, projectId ?? null, requiredScope, options);
  if (!locked) return { receiptKey: idempotencyKey, source: undefined };
  const type: 'mcp_oauth' | 'personal_access_token' = locked.oauth ? 'mcp_oauth' : 'personal_access_token';
  return {
    receiptKey: `${locked.oauth ? 'oauth' : 'pat'}:${sha256(JSON.stringify([locked.tokenId, idempotencyKey]))}`,
    source: { type, credentialId: locked.tokenId, operationIdHash: sha256(idempotencyKey) } as const,
  };
}

// Credentials must be checked against the actual project before taking board locks.
// A browser session can resolve its scope inside the lock statement.
export async function lockCardSave(
  c: Context, client: pg.ClientBase, actorId: string, cardId: string, key: string,
  minimum: 'member' | 'manager' = 'member', assignees: string[] = [], comment = false,
) {
  let projectId: string | undefined;
  if (c.get('authType') === 'token') {
    const { rows: [card] } = await client.query('SELECT project_id,state FROM cards WHERE id=$1', [cardId]);
    if (!card || (!comment && card.state !== 'active')) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    projectId = card.project_id;
  }
  const machine = await lockMachineWrite(c, client, projectId, key, 'cards:change', { hideProjectMismatch: true });
  const held = await acquireSaveLock(client, projectId, actorId, minimum, cardId, assignees,
    machine.receiptKey, comment ? 'commentCard' : 'activeCard');
  assertWritableSave(held);
  return { ...machine, held, projectId: held.projectId, boardId: held.boardId };
}

// The Node harness has no Worker environment. Scope positive probes to this
// pool so isolated test schemas and rolling upgrades cannot share answers.
export function cacheSaveSchema(c: Context, next: Next) {
  return withSchemaCache(c.env ?? getPool(), async () => {
    await next();
    if (c.error) invalidateSchemaOnError(c.error);
  });
}
