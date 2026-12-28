import { requireJson } from '../require-json.ts';
import { settings } from '../../adapters/pr-moves.ts';
import { inTransaction } from '../../adapters/github.ts';
import { prMovesInputSchema, prMovesResponseSchema } from '@flowboard/contracts';
import { Hono, type Context } from 'hono';
import {
  cardPullRequestsResponseSchema, connectGithubInputSchema, githubIntegrationResponseSchema, githubSecretResponseSchema,
  parseOrThrow, rotateGithubSecretInputSchema, type GithubWebhookResult,
} from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { consumeActorWindows } from '../../adapters/rate-limit-postgres.ts';
import {
  applyPullRequest, connectGithub, disconnectGithub, findWebhookConnection, getGithubIntegration,
  listCardPullRequests, noteDelivery, rotateGithubSecret, type GithubSetup,
} from '../../adapters/github.ts';
import { getHostedMcpConfig } from '../../services/hosted-mcp-config.ts';
import { bodyDigest, deriveSecret, readPullRequestEvent, verifySignature, webhookKey } from '../../services/github-webhook.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

function actorId(c: Context): string {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  return actor.id;
}

const cursorSecret = (c: Context): string | undefined =>
  (c.env as { CURSOR_SECRET?: string } | undefined)?.CURSOR_SECRET ?? process.env['CURSOR_SECRET'];

export function createGithubRoutes(options: { publicOrigin?: string } = {}) {
  const routes = new Hono<{ Variables: { requestId: string } }>();

  // The address shown to people is the configured public origin, never the request's own host.
  const setupOf = (c: Context): GithubSetup | null => {
    const key = webhookKey(cursorSecret(c));
    if (!key) return null;
    try { return { key, origin: getHostedMcpConfig(c, options.publicOrigin).origin }; } catch { return null; }
  };

  routes.get('/boards/:boardId/pr-moves', authMiddleware, async (c) => {
    const data = await inTransaction(getPool(c), db => settings(db, c.req.param('boardId'), actorId(c)));
    return c.json(prMovesResponseSchema.parse({ data }));
  });

  routes.put('/boards/:boardId/pr-moves', authMiddleware, async (c) => {
    requireJson(c);
    const input = parseOrThrow(prMovesInputSchema, await c.req.json());
    const data = await inTransaction(getPool(c), db => settings(db, c.req.param('boardId'), actorId(c), input));
    return c.json(prMovesResponseSchema.parse({ data }));
  });

  routes.get('/projects/:projectId/github', authMiddleware, async (c) =>
    c.json(githubIntegrationResponseSchema.parse({ data: await getGithubIntegration(getPool(c), c.req.param('projectId'), actorId(c), setupOf(c)) })));

  // No idempotency receipt on purpose: a receipt must not hold the secret, and the one-active-connection
  // index already stops a repeat (409). Someone who lost the answer makes a new secret instead.
  routes.post('/projects/:projectId/github', authMiddleware, async (c) => {
    requireJson(c);
    const input = parseOrThrow(connectGithubInputSchema, await c.req.json());
    const data = await connectGithub(getPool(c), c.req.param('projectId'), actorId(c), setupOf(c), input.repositories ?? []);
    c.header('Cache-Control', 'no-store');
    return c.json(githubSecretResponseSchema.parse({ data }), 201);
  });

  routes.post('/projects/:projectId/github/:connectionId/secret', authMiddleware, async (c) => {
    requireJson(c);
    const { expectedVersion } = parseOrThrow(rotateGithubSecretInputSchema, await c.req.json());
    const data = await rotateGithubSecret(getPool(c), c.req.param('projectId'), c.req.param('connectionId'), actorId(c), setupOf(c), expectedVersion);
    c.header('Cache-Control', 'no-store');
    return c.json(githubSecretResponseSchema.parse({ data }));
  });

  routes.delete('/projects/:projectId/github/:connectionId', authMiddleware, async (c) => {
    await disconnectGithub(getPool(c), c.req.param('projectId'), c.req.param('connectionId'), actorId(c));
    return c.json({ data: { success: true as const } });
  });

  routes.get('/cards/:cardId/pull-requests', authMiddleware, async (c) =>
    c.json(cardPullRequestsResponseSchema.parse(await listCardPullRequests(getPool(c), c.req.param('cardId'), actorId(c)))));

  /**
   * GitHub calls this address. There is no session: the signature over the exact bytes is the only
   * authority, and it reaches one project. Cookies are never read here. Personal access tokens are
   * refused earlier by the bearer allow-list. The 1 MiB body cap and the per-address write limit in
   * app.ts run before any database work.
   */
  routes.post('/webhooks/github/:connectionId', async (c) => {
    const answer = (result: GithubWebhookResult, status: 200 | 202 = 200) => c.json({ data: { result } }, status);
    requireJson(c);
    const kind = c.req.header('x-github-event') ?? '';
    // Depends on the header alone, so it says nothing about whether this address exists.
    if (kind !== 'ping' && kind !== 'pull_request') return answer('ignored', 202);

    const connectionId = c.req.param('connectionId');
    const signature = c.req.header('x-hub-signature-256');
    const deliveryId = (c.req.header('x-github-delivery') ?? '').toLowerCase();
    // One refusal for a wrong address, a wrong secret, a changed body and a connection that is gone.
    const refuse = () => HttpError.unauthorized('This delivery could not be verified.');
    if (!/^sha256=[0-9a-f]{64}$/.test(signature ?? '') || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(deliveryId)
      || !/^ghc_[a-f0-9-]{36}$/.test(connectionId)) throw refuse();

    const body = new Uint8Array(await c.req.arrayBuffer());
    const pool = getPool(c);
    const key = webhookKey(cursorSecret(c));
    const connection = await findWebhookConnection(pool, connectionId);
    // The signature is always computed, so an unknown address takes as long as a wrong secret.
    const secret = key && connection ? deriveSecret(key, connection.id, connection.salt) : 'unknown-connection';
    const signed = verifySignature(secret, body, signature);
    if (!signed || !key || !connection) throw refuse();

    if (kind === 'ping') {
      await noteDelivery(pool, connection, 'ping');
      return answer('pong');
    }
    const event = readPullRequestEvent(JSON.parse(new TextDecoder().decode(body)));
    if (event === 'ignored') return answer('ignored', 202);
    if (!event) throw HttpError.badRequest('This pull request event could not be read.');

    try {
      const client = await pool.connect();
      try { await consumeActorWindows(client, connection.id, ['github-webhook']); } finally { client.release(); }
      const result = await applyPullRequest(pool, connection, { deliveryId, bodySha256: bodyDigest(body), event });
      if (result === null) throw refuse();
      return answer(result);
    } catch (error) {
      // A busy board: nothing was saved, so the same delivery can be sent again.
      if ((error as { code?: unknown } | null)?.code === '55P03') {
        throw HttpError.serviceUnavailable('SERVICE_UNAVAILABLE', 'Flowboard is busy. Send this delivery again shortly.');
      }
      throw error;
    }
  });

  return routes;
}
