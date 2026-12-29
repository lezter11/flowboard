import type { Context } from 'hono';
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
  projectId: string,
  idempotencyKey: string,
  requiredScope: 'cards:create' | 'cards:change',
  options?: LockOptions,
) {
  const locked = await lockMachineCredential(c, client, projectId, requiredScope, options);
  if (!locked) return { receiptKey: idempotencyKey, source: undefined };
  const type: 'mcp_oauth' | 'personal_access_token' = locked.oauth ? 'mcp_oauth' : 'personal_access_token';
  return {
    receiptKey: `${locked.oauth ? 'oauth' : 'pat'}:${sha256(JSON.stringify([locked.tokenId, idempotencyKey]))}`,
    source: { type, credentialId: locked.tokenId, operationIdHash: sha256(idempotencyKey) } as const,
  };
}
