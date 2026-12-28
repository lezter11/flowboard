import assert from 'node:assert/strict';
import test from 'node:test';
import type { Context } from 'hono';
import type { TokenScope } from '@flowboard/contracts';
import {
  PERSONAL_ACCESS_TOKEN_ROUTES,
  enforcePersonalAccessTokenPolicy,
  matchPersonalAccessTokenRoute,
} from '../src/http/middleware/token-policy.ts';
import {
  HostedOAuthError,
  approvedHostedScopes,
  parseHostedScopes,
} from '../src/adapters/hosted-oauth.ts';

function fakeContext(input: {
  method: string;
  url: string;
  scopes: TokenScope[];
  projectId: string | null;
}): Context {
  return {
    req: { method: input.method, url: input.url },
    get(key: string) {
      if (key === 'tokenScopes') return input.scopes;
      if (key === 'tokenProjectId') return input.projectId;
      return undefined;
    },
  } as unknown as Context;
}

test('PAT/MCP allowlist matches exactly the ten permitted routes and scopes', () => {
  assert.equal(PERSONAL_ACCESS_TOKEN_ROUTES.length, 10);
  const expected: Array<[string, string, TokenScope, string]> = [
    ['GET', '/api/v1/projects', 'projects:read', 'directory'],
    ['GET', '/api/v1/projects/proj_1/boards', 'boards:read', 'project'],
    ['GET', '/api/v1/boards/brd_1/metadata', 'boards:read', 'board'],
    ['GET', '/api/v1/projects/proj_1/cards/search', 'cards:read', 'project'],
    ['GET', '/api/v1/cards/crd_1', 'cards:read', 'card'],
    ['GET', '/api/v1/me/tasks', 'cards:read', 'tasks'],
    ['POST', '/api/v1/cards/crd_1/move', 'cards:change', 'card'],
    ['POST', '/api/v1/cards/crd_1/comments', 'cards:change', 'card'],
    ['PATCH', '/api/v1/cards/crd_1', 'cards:change', 'card'],
    ['POST', '/api/v1/boards/brd_1/cards', 'cards:create', 'board'],
  ];
  for (const [method, path, scope, resource] of expected) {
    const matched = matchPersonalAccessTokenRoute(method, path);
    assert.ok(matched, `${method} ${path}`);
    assert.equal(matched.policy.scope, scope, `${method} ${path}`);
    assert.equal(matched.policy.resource, resource, `${method} ${path}`);
  }
});

test('PAT/MCP allowlist denies delete, bulk, undo, comment edits, snapshots and encoded separators', () => {
  for (const [method, path] of [
    ['DELETE', '/api/v1/cards/crd_1'],
    ['POST', '/api/v1/cards/crd_1/delete'],
    ['POST', '/api/v1/cards/crd_1/restore'],
    ['POST', '/api/v1/cards/crd_1/move-undo'],
    ['GET', '/api/v1/cards/crd_1/comments'],
    ['PATCH', '/api/v1/comments/cmt_1'],
    ['DELETE', '/api/v1/comments/cmt_1'],
    ['GET', '/api/v1/boards/brd_1'],
    ['GET', '/api/v1/projects/proj_1/trash'],
    ['POST', '/api/v1/boards/brd_1/imports'],
    ['GET', '/api/v1/tokens'],
    ['POST', '/api/v1/tokens'],
    ['GET', '/api/v1/session'],
    ['POST', '/api/v1/cards/crd_1%2Fdelete'],
    ['PATCH', '/api/v1/cards/..'],
    ['PATCH', '/api/v1/cards/%2e%2e'],
    ['PATCH', '/api/v1/cards/crd%00evil'],
  ] as const) {
    assert.equal(matchPersonalAccessTokenRoute(method, path), null, `${method} ${path}`);
  }
});

test('policy enforcement rejects missing scopes, forbidden routes and legacy project-less tokens', async () => {
  await assert.rejects(
    enforcePersonalAccessTokenPolicy(fakeContext({
      method: 'DELETE', url: 'https://flowboard.example/api/v1/cards/crd_1',
      scopes: ['cards:read', 'cards:create', 'cards:change'], projectId: 'proj_1',
    })),
    { status: 403, code: 'TOKEN_OPERATION_FORBIDDEN' },
  );
  for (const [method, path] of [
    ['POST', '/api/v1/cards/crd_1/move'],
    ['POST', '/api/v1/cards/crd_1/comments'],
    ['PATCH', '/api/v1/cards/crd_1'],
  ] as const) {
    await assert.rejects(
      enforcePersonalAccessTokenPolicy(fakeContext({
        method, url: `https://flowboard.example${path}`,
        scopes: ['projects:read', 'boards:read', 'cards:read', 'cards:create'], projectId: 'proj_1',
      })),
      { status: 403, code: 'TOKEN_SCOPE_REQUIRED' },
    );
    await assert.rejects(
      enforcePersonalAccessTokenPolicy(fakeContext({
        method, url: `https://flowboard.example${path}`,
        scopes: ['cards:change'], projectId: null,
      })),
      { status: 403, code: 'TOKEN_PROJECT_FORBIDDEN' },
    );
  }
  await assert.rejects(
    enforcePersonalAccessTokenPolicy(fakeContext({
      method: 'GET', url: 'https://flowboard.example/api/v1/me/tasks?projectId=proj_1',
      scopes: ['cards:read'], projectId: null,
    })),
    { status: 403, code: 'TOKEN_PROJECT_FORBIDDEN' },
  );
});

test('hosted OAuth scope parsing and approval default to read-only and keep write boxes independent', () => {
  assert.deepEqual(
    parseHostedScopes(undefined),
    ['projects:read', 'boards:read', 'cards:read', 'cards:create', 'cards:change', 'offline_access'],
  );
  assert.deepEqual(parseHostedScopes('cards:read cards:change'), ['cards:read', 'cards:change']);
  for (const bad of ['', 'offline_access', 'cards:read cards:read', 'cards:read cards:delete', 'projects:read boards:read cards:read cards:create cards:change offline_access extra']) {
    assert.throws(() => parseHostedScopes(bad), HostedOAuthError);
  }
  const requested = ['projects:read', 'boards:read', 'cards:read', 'cards:create', 'cards:change', 'offline_access'];
  assert.deepEqual(approvedHostedScopes(requested), ['projects:read', 'boards:read', 'cards:read', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, true, false), ['projects:read', 'boards:read', 'cards:read', 'cards:create', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, false, true), ['projects:read', 'boards:read', 'cards:read', 'cards:change', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, true, true), requested);
  assert.throws(() => approvedHostedScopes(['cards:change', 'offline_access'], false, false), HostedOAuthError);
});
