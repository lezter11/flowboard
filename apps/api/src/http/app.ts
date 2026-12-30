import { invalidateSchemaOnError } from '../adapters/schema-ready.ts';
import { requestForms } from './routes/request-forms.ts';
import { jobHealth } from '../services/job-health.ts';
import { HttpError } from './errors.ts';
import { imageVerifierStorage, type ImageVerifier } from '../services/image-verifier.ts';
import { imageAdmissionMiddleware, isImageMemoryWrite } from './middleware/image-admission.ts';
import { DEFAULT_LIMITS, type Limits } from '../services/limits.ts';
import { Hono } from 'hono';
import { TrieRouter } from 'hono/router/trie-router';
import { cors } from 'hono/cors';
import type pg from 'pg';
import {
  correlationMiddleware,
  timingMiddleware,
  routeBodyLimitMiddleware,
  deadlineMiddleware,
  errorHandler,
  notFoundHandler,
  DEFAULT_BODY_LIMIT_BYTES,
  DEFAULT_DEADLINE_MS,
} from './middleware/index.ts';
import { originCheckMiddleware, isTrustedOrigin } from './middleware/origin.ts';
import { personalAccessTokenMiddleware } from './middleware/auth.ts';
import { rateLimitMiddleware, windowRateLimitMiddleware, type RateLimiterResolver, type WindowCounterResolver } from './middleware/rate-limit.ts';
import { cloudflareRateLimiter } from '../adapters/rate-limit-cloudflare.ts';
import { postgresWindowCounter } from '../adapters/rate-limit-postgres.ts';
import { getPool } from '../adapters/postgres.ts';
import { guideRoutes } from './routes/guides.ts';
import { pinnedBoardsRoutes } from './routes/pinned-boards.ts';
import { liveRoutes } from './routes/live.ts';
import { changesRoutes } from './routes/changes.ts';
import { sessionRoutes } from './routes/session.ts';
import { googleAuthRoutes } from './routes/google-auth.ts';
import { workspacesRoutes } from './routes/workspaces.ts';
import { projectsRoutes } from './routes/projects.ts';
import { invitationsRoutes } from './routes/invitations.ts';
import { membersRoutes } from './routes/members.ts';
import { boardsRoutes } from './routes/boards.ts';
import { boardGrantsRoutes } from './routes/board-grants.ts';
import { cardsRoutes } from './routes/cards.ts';
import { commentsRoutes } from './routes/comments.ts';
import { trashRoutes } from './routes/trash.ts';
import { imagesRoutes } from './routes/images.ts';
import { importsRoutes } from './routes/imports.ts';
import { activityRoutes } from './routes/activity.ts';
import { notificationsRoutes } from './routes/notifications.ts';
import { systemRoutes } from './routes/system.ts';
import { tokensRoutes } from './routes/tokens.ts';
import { createGithubRoutes } from './routes/github.ts';
import { isGithubWebhookPath } from '../services/github-webhook.ts';
import { setGlobalPool, poolStorage, createPool } from '../adapters/postgres.ts';
import { runWithStorageDriver, type StorageDriver } from '../adapters/storage.ts';
import { readHostedMcpContext } from './hosted-mcp-context.ts';
import { handleHostedMcpRequest } from './routes/hosted-mcp.ts';
import { createHostedOAuthRoutes } from './routes/hosted-oauth.ts';
import { getHostedMcpConfig, HOSTED_MCP_PATH } from '../services/hosted-mcp-config.ts';
import { hostedOAuthBodyMiddleware, isHostedOAuthBodyRequest } from './middleware/hosted-oauth-body.ts';

declare module 'hono' {
  interface ContextVariableMap {
    pool?: pg.Pool;
    hostedMcpWork?: Promise<void>;
  }
}

export interface CreateAppOptions {
  requestBindings?: () => {
    pool: pg.Pool;
    limits: Limits;
    storage: StorageDriver | null;
    imageVerifier: ImageVerifier | null;
  };
  bodyLimitBytes?: number;
  deadlineMs?: number;
  imageDeadlineMs?: number;
  imageBodyReadDeadlineMs?: number;
  // Runtime cleanup follows real retained work, even after a caller timeout.
  onImageWorkLifetime?: (work: Promise<void>) => void;
  onMcpWorkLifetime?: (work: Promise<void>) => void;
  mcpPublicOrigin?: string;
  pool?: pg.Pool;
  // Defaults to the Cloudflare binding lookup; tests inject a fake limiter.
  rateLimiter?: RateLimiterResolver;
  // Defaults to the request's PostgreSQL pool; tests inject a fake counter.
  windowCounter?: WindowCounterResolver;
  // Deployed Worker only: absent Cloudflare bindings are logged as deployment faults.
  rateLimitBindingsRequired?: boolean;
  // Image bytes for this app. Pass null when no bucket is bound: image routes then return 503 CONFIG_ERROR.
  // Omit to use the process default (tests set MemoryStorageDriver).
  storage?: StorageDriver | null;
  imageVerifier?: ImageVerifier | null;
  // Own-projects limits (B-17). Pass limitsFromEnv(env) on the Worker. Omit for the defaults.
  limits?: Limits;
}

export function createApp(probeDatabase: () => Promise<void> = async () => {}, options?: CreateAppOptions) {
  if (options?.requestBindings && (options.pool || options.limits || options.storage !== undefined || options.imageVerifier !== undefined)) {
    throw new Error('requestBindings supplies pool, limits, storage and imageVerifier together');
  }
  if (options?.pool) {
    setGlobalPool(options.pool);
  }

  const app = new Hono<{ Variables: { requestId: string; pool?: pg.Pool; limits?: Limits } }>({ router: new TrieRouter() });
  const bindings = options?.requestBindings;
  const limits: Limits = options?.limits ?? { ...DEFAULT_LIMITS };
  app.use('*', async (c, next) => {
    if (bindings) {
      const state = bindings();
      c.set('limits', state.limits);
      c.set('pool', state.pool);
      return poolStorage.run(state.pool, () => runWithStorageDriver(state.storage,
        () => imageVerifierStorage.run(state.imageVerifier, next)));
    }
    c.set('limits', limits);
    await next();
  });

  // The upgrade owns its origin and session checks. Header middleware can
  // rebuild a Response and lose its socket, so finish the handshake here.
  // The flood limit is safe here: it refuses or steps aside and never touches the answer.
  app.use('/api/v1/live', rateLimitMiddleware(options?.rateLimiter ?? cloudflareRateLimiter, { bindingsRequired: options?.rateLimitBindingsRequired ?? false }));
  app.route('/api/v1', liveRoutes);

  // 0. CORS middleware for browser frontend integration & preflight handling
  const browserCors = cors({
    origin: (origin, c) => (!origin ? origin : isTrustedOrigin(origin, c) ? origin : null),
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'Idempotency-Key',
      'If-Match',
      'X-Dev-Secret',
    ],
    exposeHeaders: ['X-Request-Id', 'Server-Timing', 'Content-Disposition', 'ETag'],
    maxAge: 86400,
  });
  app.use('*', (c, next) => c.req.path === HOSTED_MCP_PATH ? next() : browserCors(c, next));

  // 0b. Database pool injection middleware: binds injected pool or request-scoped worker pool to context and AsyncLocalStorage
  const injectedPool = options?.pool;
  if (injectedPool) {
    app.use('*', async (c, next) => {
      const selected = readHostedMcpContext(c.req.raw)?.pool ?? injectedPool;
      c.set('pool', selected);
      return poolStorage.run(selected, () => next());
    });
  } else if (!bindings) {
    app.use('*', async (c, next) => {
      const trustedPool = readHostedMcpContext(c.req.raw)?.pool;
      if (trustedPool) {
        c.set('pool', trustedPool);
        return poolStorage.run(trustedPool, () => next());
      }
      const env = c.env as { HYPERDRIVE?: { connectionString?: string }; DATABASE_URL?: string } | undefined;
      const connStr = env?.HYPERDRIVE?.connectionString ?? env?.DATABASE_URL;
      if (connStr) {
        const requestPool = createPool(connStr, 1);
        c.set('pool', requestPool);
        try {
          return await poolStorage.run(requestPool, () => next());
        } finally {
          await c.get('hostedMcpWork');
          await requestPool.end();
        }
      }
      await next();
    });
  }

  if (options?.storage !== undefined) {
    const scopedStorage = options.storage;
    app.use('*', (_c, next) => runWithStorageDriver(scopedStorage, () => next()));
  }

  if (!bindings) app.use('*', (_c, next) => imageVerifierStorage.run(options?.imageVerifier ?? null, () => next()));

  // 1. Correlation middleware: assigns or validates x-request-id and sets requestId in context
  app.use('*', correlationMiddleware);
  // 2. Timing starts here, so sign-in, token and limit checks count towards the time a person waited.
  app.use('*', timingMiddleware);
  // OAuth/consent forms own a bounded cancellable16KiB reader and actual work
  // lifetime before the general body buffer, cookie policy and rate middleware.
  app.use('*', hostedOAuthBodyMiddleware({
    deadlineMs: options?.deadlineMs ?? DEFAULT_DEADLINE_MS,
    ...(options?.onMcpWorkLifetime === undefined ? {} : { onWorkLifetime: options.onMcpWorkLifetime }),
  }));

  // Protocol requests own their strict body/deadline/auth lifecycle before the
  // ordinary 1MiB buffer or cookie/PAT stack. No descendants match this branch.
  const protocolHandler = async (c: import('hono').Context) => {
    return handleHostedMcpRequest(c, {
      ...(options?.mcpPublicOrigin === undefined ? {} : { publicOrigin: options.mcpPublicOrigin }),
      deadlineMs: options?.deadlineMs ?? DEFAULT_DEADLINE_MS,
      ...(options?.onMcpWorkLifetime === undefined ? {} : { onWorkLifetime: options.onMcpWorkLifetime }),
      dispatch: async (request, parent) => {
        let execution;
        try { execution = parent.executionCtx; } catch { /* Node/focused harness has no execution context. */ }
        // Both runs then log the same reference.
        request.headers.set('x-request-id', parent.get('requestId'));
        return app.fetch(request, parent.env, execution);
      },
    });
  };
  app.on(['POST', 'GET', 'DELETE', 'OPTIONS'], HOSTED_MCP_PATH, protocolHandler);
  // Preserve the exact-path OAuth/method policy for HEAD and unsupported methods.
  app.use('*', (c, next) => c.req.path === HOSTED_MCP_PATH ? protocolHandler(c) : next());

  // Everyday limits per signed-in person: counted as soon as the person is known (see limitPerson).
  const personCounterFor = options?.windowCounter ?? ((c) => {
    const pool = c.get('pool');
    return pool ? postgresWindowCounter(pool) : undefined;
  });
  app.use('*', async (c, next) => {
    if (options?.rateLimitBindingsRequired || options?.windowCounter || c.get('pool')) {
      c.set('personCounter', { consume: async (...input) => {
        const counter = personCounterFor(c);
        if (!counter) throw new Error('no database pool for rate limit');
        return counter.consume(...input);
      } });
    }
    await next();
  });

  // Explicit bearer credentials never inherit cookie/public route authority.
  app.use('*', personalAccessTokenMiddleware);

  // 1b. CSRF defence for cookie-authenticated state changes (same-site Origin/Referer required)
  app.use('*', originCheckMiddleware);

  // 1c. Per-client-IP rate limits on auth, writes, invitations, imports and uploads (health excluded)
  const rateLimitOptions = { bindingsRequired: options?.rateLimitBindingsRequired ?? false };
  const ordinaryRateLimit = rateLimitMiddleware(options?.rateLimiter ?? cloudflareRateLimiter, rateLimitOptions);
  app.use('*', (c, next) => c.get('machineCredentialKind') === 'mcp_oauth' ? next() : ordinaryRateLimit(c, next));
  // Exact limits on sign-in, invitations, imports and uploads: counted in PostgreSQL, fail closed.
  app.use('*', windowRateLimitMiddleware(
    options?.windowCounter ?? ((c) => postgresWindowCounter(getPool(c))),
    rateLimitOptions,
  ));

  // A single isolate owns one buffered image write/full decode at a time. This
  // precedes Hono's body buffer and bounds slow streamed bodies independently.
  app.use('*', imageAdmissionMiddleware(options?.bodyLimitBytes,options?.imageBodyReadDeadlineMs,options?.onImageWorkLifetime));

  // 3. Body limit middleware: 1 MiB by default; 5 MiB XLSX imports and 10 MiB image content only for
  // a signed-in request on those routes (B-7). Refused with 413 PAYLOAD_TOO_LARGE.
  const ordinaryBodyLimit = routeBodyLimitMiddleware(options?.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES);
  app.use('*', (c, next) => isHostedOAuthBodyRequest(c.req.method, c.req.path) ? next() : ordinaryBodyLimit(c, next));

  // 4. Full image verification has a bounded10s HTTP budget; ordinary Node
  // requests keep5s. Explicit deadlineMs remains a focused-test override unless
  // imageDeadlineMs is supplied (Worker ordinary25s/image10s are explicit).
  const ordinaryDeadline=deadlineMiddleware(options?.deadlineMs??DEFAULT_DEADLINE_MS);
  const imageDeadline=deadlineMiddleware(options?.imageDeadlineMs??options?.deadlineMs??10_000);
  // GitHub gives up on a webhook after 10 seconds, so answer before that.
  const webhookDeadline=deadlineMiddleware(Math.min(8_000,options?.deadlineMs??DEFAULT_DEADLINE_MS));
  app.use('*',(c,next)=>c.get('machineCredentialKind') === 'mcp_oauth' || isHostedOAuthBodyRequest(c.req.method,c.req.path) ? next()
    : isImageMemoryWrite(c.req.method,c.req.path)?imageDeadline(c,next)
    : isGithubWebhookPath(c.req.path)?webhookDeadline(c,next):ordinaryDeadline(c,next));

  // Default no-store cache policy for private application endpoints
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store');
    }
  });

  // Health and readiness probes
  app.get('/health/live', (c) => c.json({ data: { status: 'ok' } }));
  app.get('/health/ready', async (c) => {
    try {
      await probeDatabase();
      return c.json({ data: { status: 'ready' } });
    } catch {
      return c.json(
        {
          error: {
            code: 'DATABASE_UNAVAILABLE',
            message: 'Database is unavailable.',
            requestId: c.get('requestId'),
          },
        },
        503,
      );
    }
  });

  // Says only whether the scheduled jobs keep up, never which one or why. The site-down check reads it.
  app.get('/health/jobs', async (c) => {
    c.header('Cache-Control', 'no-store');
    const status = await jobHealth(getPool(c));
    if (status === 'late') throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'Scheduled work is behind.');
    return c.json({ data: { status } });
  });

  // Mount API v1 routes
  app.route('/api/v1/me/guides', guideRoutes);
  app.route('/api/v1/me/pinned-boards', pinnedBoardsRoutes);
  app.route('/api/v1', changesRoutes);
  app.route('/api/v1/session', sessionRoutes);
  app.route('/api/v1/auth', googleAuthRoutes);
  app.route('', workspacesRoutes);
  app.route('', projectsRoutes);
  app.route('/api/v1', invitationsRoutes);
  app.route('/api/v1', membersRoutes);
  app.route('', boardsRoutes);
  app.route('/api/v1', boardGrantsRoutes);
  app.route('', cardsRoutes);
  app.route('', requestForms);
  app.route('/api/v1', commentsRoutes);
  app.route('/api/v1', trashRoutes);
  app.route('', imagesRoutes);
  app.route('/api/v1', importsRoutes);
  app.route('/api/v1', activityRoutes);
  app.route('/api/v1', notificationsRoutes);
  app.route('/api/v1/system', systemRoutes);
  app.route('', tokensRoutes);
  app.route('/api/v1', createGithubRoutes(options?.mcpPublicOrigin === undefined ? {} : { publicOrigin: options.mcpPublicOrigin }));
  app.route('', createHostedOAuthRoutes(options?.mcpPublicOrigin === undefined ? {} : { publicOrigin: options.mcpPublicOrigin }));

  const resourceMetadata = (c: import('hono').Context) => {
    const config = getHostedMcpConfig(c, options?.mcpPublicOrigin);
    c.header('Cache-Control', 'no-store');
    return c.json({ resource: config.resource, resource_name: 'Flowboard', authorization_servers: [config.issuer],
      bearer_methods_supported: ['header'], scopes_supported: ['projects:read', 'boards:read', 'cards:read', 'cards:create','cards:change'] });
  };
  app.get('/.well-known/oauth-protected-resource/api/v1/mcp', resourceMetadata);
  app.get('/.well-known/oauth-protected-resource', resourceMetadata);
  app.get('/.well-known/oauth-authorization-server', c => {
    const config = getHostedMcpConfig(c, options?.mcpPublicOrigin);
    c.header('Cache-Control', 'no-store');
    return c.json({ issuer: config.issuer, authorization_endpoint: config.authorizationEndpoint,
      token_endpoint: config.tokenEndpoint, registration_endpoint: config.registrationEndpoint,
      revocation_endpoint: config.revocationEndpoint, response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
      scopes_supported: ['projects:read', 'boards:read', 'cards:read', 'cards:create','cards:change', 'offline_access'] });
  });

  // Central not-found and error handling
  app.notFound(notFoundHandler);
  app.onError((error, c) => {
    invalidateSchemaOnError(error);
    return errorHandler(error, c);
  });

  return app;
}
