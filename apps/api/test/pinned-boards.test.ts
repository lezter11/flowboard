import pg from 'pg';
import assert from 'node:assert/strict';
import test from 'node:test';
import { pinBoardResponseSchema, pinnedBoardsResponseSchema } from '@flowboard/contracts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { acquireWriteGrantLock, acquireWritableProjectContextLock } from '../src/adapters/rbac.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { routeAuthFixture } from './support/route-auth-fixture.ts';

test('pinned boards across migration 0037, permissions, limit, concurrency, revocation and cascades', async (t) => {
  const f = await lifecycleFixture(t, 36);
  const listPath = '/me/pinned-boards';
  const pinPath = (boardId: string) => `/me/pinned-boards/${encodeURIComponent(boardId)}`;

  const list = async (actor = 'owner') => {
    const response = await f.request('GET', listPath, actor);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return pinnedBoardsResponseSchema.parse(await response.json()).data;
  };
  const pin = (boardId: string, actor = 'owner') => f.request('PUT', pinPath(boardId), actor);
  const unpin = (boardId: string, actor = 'owner') => f.request('DELETE', pinPath(boardId), actor);

  // Before migration 0037: reads return empty with available:false; pin/unpin say coming soon
  // for authorized callers, while outsiders still get 404 (never leaking rollout state).
  assert.deepEqual(await list(), { available: false, boards: [] });
  assert.equal((await pin('brd', 'outsider')).status, 404);
  const beforePin = await pin('brd', 'owner');
  assert.equal(beforePin.status, 409);
  assert.equal(((await beforePin.json()) as { error: { code: string } }).error.code, 'PINNED_BOARDS_UNAVAILABLE');
  const beforeUnpin = await unpin('brd', 'owner');
  assert.equal(beforeUnpin.status, 409);
  assert.equal(((await beforeUnpin.json()) as { error: { code: string } }).error.code, 'PINNED_BOARDS_UNAVAILABLE');

  assert.equal((await unpin('missing', 'outsider')).status, 409);
  const { applied } = await runMigrations(f.pool);
  assert.deepEqual(applied.map((m) => m.version), ['0037', '0038', '0039', '0040', '0041', '0042', '0043', '0044', '0045', '0046', '0047', '0048']);

  const publicGrants = await f.pool.query(
    `SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
     AND has_table_privilege(oid, 'pinned_boards', 'SELECT,INSERT,UPDATE,DELETE')`,
  );
  assert.deepEqual(publicGrants.rows, []);

  // A test schema is owned by the harness. Simulate individual missing
  // privileges in the readiness probe without relying on cluster role grants.
  // Exercise both pool reads and transactions through the mounted HTTP routes.
  for (const right of ['SELECT', 'INSERT', 'DELETE']) {
    const original = pg.Client.prototype.query;
    const term = `has_table_privilege(to_regclass('pinned_boards'), '${right}')`;
    const probe = t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, sql: unknown, ...args: unknown[]) {
      const statement = typeof sql === 'string' ? sql.replace(term, 'FALSE') : sql;
      return Reflect.apply(original, this, [statement, ...args]);
    });
    try {
      assert.deepEqual(await list(), { available: false, boards: [] }, right);
      for (const response of [await pin('brd'), await unpin('brd')]) {
        assert.equal(response.status, 409, right);
        assert.equal((await response.json() as { error: { code: string } }).error.code, 'PINNED_BOARDS_UNAVAILABLE');
      }
    } finally {
      probe.mock.restore();
    }
  }

  // CSRF check: foreign Origin rejected with 403 and no state change.
  const csrfDenied = await f.app.request(`http://localhost/api/v1${pinPath('brd')}`, {
    method: 'PUT',
    headers: {
      cookie: `flowboard_session=${f.actors.owner!.session.id}`,
      origin: 'https://foreign.example',
    },
  });
  assert.equal(csrfDenied.status, 403);
  assert.deepEqual(await list(), { available: true, boards: [] });

  // Deleted account between auth validation and pinned-boards read/write returns 401.
  const rawQuery = f.pool.query.bind(f.pool);
  const missingUser = t.mock.method(f.pool, 'query', (sql: unknown, ...args: unknown[]) => {
    if (typeof sql === 'string' && sql.includes('SELECT 1 FROM users WHERE id = $1')) {
      return Promise.resolve({ rows: [], rowCount: 0 });
    }
    return Reflect.apply(rawQuery, f.pool, [sql, ...args]);
  });
  try {
    assert.equal((await f.request('GET', listPath, 'owner')).status, 401);
  } finally {
    missingUser.mock.restore();
  }

  // Seed 8 more boards directly so we can test the 5-pin cap and concurrency without hitting board-create rate limits.
  const extraBoardIds: string[] = [];
  for (let i = 1; i <= 8; i++) {
    const id = `brd_pin_${i}`;
    extraBoardIds.push(id);
    await f.pool.query(
      `INSERT INTO boards (id, workspace_id, project_id, name, created_at, updated_at)
       VALUES ($1, 'ws', 'prj', $2, NOW(), NOW())`,
      [id, `Pin board ${i}`],
    );
  }
  const allBoardIds = ['brd', ...extraBoardIds];

  // Authorization: outsider and grantless member receive 404 on PUT; granted viewer can pin.
  assert.equal((await pin('brd', 'outsider')).status, 404);
  assert.equal((await pin(extraBoardIds[0]!, 'viewer')).status, 404);
  assert.equal((await pin(extraBoardIds[0]!, 'manager')).status, 404);
  assert.equal((await pin('missing', 'manager')).status, 404);

  // Pinning as owner succeeds and is idempotent.
  const pinnedRes = await pin('brd', 'owner');
  assert.equal(pinnedRes.status, 200, await pinnedRes.clone().text());
  const pinnedItem = pinBoardResponseSchema.parse(await pinnedRes.json()).data;
  assert.equal(pinnedItem.boardId, 'brd');
  assert.equal(pinnedItem.projectId, 'prj');
  assert.equal(pinnedItem.boardName, 'Retention');
  assert.equal(pinnedItem.projectName, 'Retention');

  const repeatRes = await pin('brd', 'owner');
  assert.equal(repeatRes.status, 200);
  assert.equal(pinBoardResponseSchema.parse(await repeatRes.json()).data.pinnedAt, pinnedItem.pinnedAt);

  // Per-user isolation: viewer cannot see owner's pin or delete it.
  assert.deepEqual((await list('viewer')).boards, []);
  assert.equal((await unpin('brd', 'viewer')).status, 204);
  assert.deepEqual((await list('owner')).boards.map((b) => b.boardId), ['brd']);

  // Limit of 5 + concurrency: 8 simultaneous pin requests on top of 1 existing pin ->
  // strictly 4 succeed (total 5) and strictly 4 fail with 409 QUOTA_EXCEEDED.
  const concurrent = await Promise.all(extraBoardIds.map((id) => pin(id, 'owner')));
  const ok = concurrent.filter((r) => r.status === 200);
  const limited = concurrent.filter((r) => r.status === 409);
  assert.equal(ok.length, 4, `expected 4 succeeding concurrent pins, got ${ok.length}`);
  assert.equal(limited.length, 4, `expected 4 quota-refused concurrent pins, got ${limited.length}`);
  for (const refused of limited) {
    const body = (await refused.json()) as { error: { code: string; details: Record<string, unknown> } };
    assert.equal(body.error.code, 'QUOTA_EXCEEDED');
    assert.deepEqual(body.error.details, {
      scope: 'pinned_boards',
      limit: 5,
      current: 5,
      remedy: 'unpin_board',
    });
  }
  const ownerPins = await list('owner');
  assert.equal(ownerPins.boards.length, 5);

  // Re-pinning an already-pinned board while at the limit remains idempotent (200).
  assert.equal((await pin('brd', 'owner')).status, 200);

  // Unpinning one frees a slot for another board.
  const freed = ownerPins.boards.find(item => item.boardId !== 'brd')!.boardId;
  const replacement = allBoardIds.find((id) => !ownerPins.boards.some((b) => b.boardId === id))!;
  assert.equal((await unpin(freed, 'owner')).status, 204);
  assert.equal((await unpin(freed, 'owner')).status, 204); // idempotent
  assert.equal((await pin(replacement, 'owner')).status, 200);
  assert.equal((await list('owner')).boards.length, 5);

  // Archived board cannot be pinned; archiving a pinned board hides it and frees the slot, while DELETE still clears it.
  await f.pool.query('UPDATE boards SET archived = TRUE WHERE id = $1', [freed]);
  const archivedPin = await pin(freed, 'owner');
  assert.equal(archivedPin.status, 409);
  assert.equal(((await archivedPin.json()) as { error: { code: string } }).error.code, 'BOARD_ARCHIVED');
  await f.pool.query('UPDATE boards SET archived = TRUE WHERE id = $1', [replacement]);
  const afterArchive = await list('owner');
  assert.equal(afterArchive.boards.length, 4);
  assert.equal(afterArchive.boards.some((b) => b.boardId === replacement), false);
  assert.equal((await unpin(replacement, 'owner')).status, 204);
  assert.equal((await f.pool.query('SELECT 1 FROM pinned_boards WHERE user_id = $1 AND board_id = $2', [f.actors.owner!.user.id, replacement])).rowCount, 0);

  // The quota race chooses arbitrary winners, including boards needed below.
  await f.pool.query('UPDATE boards SET archived = FALSE WHERE id = ANY($1::text[])', [[freed, replacement]]);

  // Grant viewer access to 5 boards, pin all 5, then revoke 1 board grant:
  // the revoked board's name disappears from reads and a new slot opens immediately.
  for (const id of extraBoardIds.slice(0, 5)) {
    await f.pool.query(
      `INSERT INTO board_grants (board_id, project_id, workspace_id, user_id, granted_by)
       VALUES ($1, 'prj', 'ws', $2, $3) ON CONFLICT DO NOTHING`,
      [id, f.actors.viewer!.user.id, f.actors.owner!.user.id],
    );
  }
  for (const id of ['brd', ...extraBoardIds.slice(0, 4)]) {
    assert.equal((await pin(id, 'viewer')).status, 200);
  }
  assert.equal((await pin(extraBoardIds[4]!, 'viewer')).status, 409);
  await f.pool.query('DELETE FROM board_grants WHERE board_id = $1 AND user_id = $2', [
    extraBoardIds[0]!,
    f.actors.viewer!.user.id,
  ]);
  const afterRevoke = await list('viewer');
  assert.equal(afterRevoke.boards.length, 4);
  assert.equal(JSON.stringify(afterRevoke).includes('Pin board 1'), false, 'revoked board name must never leak');
  // Because the revoked pin does not trap a slot, viewer can pin their 5th accessible board.
  assert.equal((await pin(extraBoardIds[4]!, 'viewer')).status, 200);
  assert.equal((await list('viewer')).boards.length, 5);

  await f.pool.query(
    `INSERT INTO board_grants (board_id, project_id, workspace_id, user_id, granted_by)
     VALUES ($1, 'prj', 'ws', $2, $3)`,
    [extraBoardIds[0]!, f.actors.viewer!.user.id, f.actors.owner!.user.id],
  );
  assert.equal((await pin(extraBoardIds[0]!, 'viewer')).status, 409);
  assert.equal((await f.pool.query('SELECT 1 FROM pinned_boards WHERE user_id=$1', [f.actors.viewer!.user.id])).rowCount, 5);

  await f.pool.query("UPDATE projects SET archived=TRUE WHERE id='prj'");
  assert.deepEqual((await list('viewer')).boards, []);
  assert.equal((await pin('brd', 'viewer')).status, 409);
  await f.pool.query("UPDATE projects SET archived=FALSE WHERE id='prj'");

  // Removing project membership hides all pinned boards in that project immediately.
  await f.pool.query(
    "UPDATE project_memberships SET status = 'removed' WHERE project_id = 'prj' AND user_id = $1",
    [f.actors.viewer!.user.id],
  );
  assert.deepEqual((await list('viewer')).boards, []);

  assert.equal((await pin('brd', 'viewer')).status, 404);
  assert.equal((await unpin('brd', 'viewer')).status, 204);
  assert.deepEqual((await list('outsider')).boards, []);

  // Schema check: every FK on pinned_boards uses ON DELETE CASCADE (user, board, project, workspace, composite).
  const fks = await f.pool.query<{ confdeltype: string; conname: string }>(
    `SELECT conname, confdeltype FROM pg_constraint
     WHERE conrelid = 'pinned_boards'::regclass AND contype = 'f'`,
  );
  assert.ok(fks.rows.length >= 5, `expected at least 5 FKs on pinned_boards, got ${fks.rows.length}`);
  assert.ok(fks.rows.every((row) => row.confdeltype === 'c'), JSON.stringify(fks.rows));

  // Deletion cascade: deleting a board removes its pin rows.
  await f.pool.query(
    `INSERT INTO boards (id, workspace_id, project_id, name, created_at, updated_at)
     VALUES ('brd_cascade', 'ws', 'prj', 'Cascade board', NOW(), NOW())`,
  );
  assert.equal((await pin('brd_cascade', 'owner')).status, 200);
  assert.equal((await f.pool.query('SELECT 1 FROM pinned_boards WHERE board_id = $1', ['brd_cascade'])).rowCount, 1);
  await f.pool.query('DELETE FROM boards WHERE id = $1', ['brd_cascade']);
  assert.equal((await f.pool.query('SELECT 1 FROM pinned_boards WHERE board_id = $1', ['brd_cascade'])).rowCount, 0);

  // Deletion cascade: deleting a user removes their pin rows (after removing restricting membership/grant rows).
  await f.pool.query('DELETE FROM board_grants WHERE user_id = $1', [f.actors.viewer!.user.id]);
  await f.pool.query('DELETE FROM project_memberships WHERE user_id = $1', [f.actors.viewer!.user.id]);
  assert.ok(((await f.pool.query('SELECT 1 FROM pinned_boards WHERE user_id = $1', [f.actors.viewer!.user.id])).rowCount ?? 0) >= 1);
  await f.pool.query('DELETE FROM users WHERE id = $1', [f.actors.viewer!.user.id]);
  assert.equal(
    (await f.pool.query('SELECT 1 FROM pinned_boards WHERE user_id = $1', [f.actors.viewer!.user.id])).rowCount,
    0,
  );

  // A stale pin can be cleared without confirming whether its board still exists.
  assert.equal((await unpin('brd', 'outsider')).status, 204);
  assert.equal((await unpin('missing', 'outsider')).status, 204);

  // Sample project deletion still works cleanly with pins and concurrent pinBoard does not deadlock removeSample.
  const sampleRes = await f.request('POST', '/projects', 'owner', { name: 'Pin Sample', isSample: true });
  assert.equal(sampleRes.status, 201, await sampleRes.clone().text());
  const sample = ((await sampleRes.json()) as { data: { id: string; workspaceId: string } }).data;
  const sampleBoardRes = await f.request('POST', `/projects/${sample.id}/boards`, 'owner', { name: 'Sample pin board' });
  assert.equal(sampleBoardRes.status, 201, await sampleBoardRes.clone().text());
  const sampleBoard = ((await sampleBoardRes.json()) as { data: { id: string } }).data;
  await f.pool.query(
    `INSERT INTO project_memberships (id, project_id, workspace_id, user_id, role, status, created_at, updated_at)
     VALUES ('pm_pin_sample', $1, $2, $3, 'member', 'active', NOW(), NOW())`,
    [sample.id, sample.workspaceId, f.actors.member!.user.id],
  );
  await f.pool.query(
    `INSERT INTO board_grants (board_id, project_id, workspace_id, user_id, granted_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [sampleBoard.id, sample.id, sample.workspaceId, f.actors.member!.user.id, f.actors.owner!.user.id],
  );

  assert.equal((await pin(sampleBoard.id, 'owner')).status, 200);
  // Simulate an in-flight member write holding project/board locks while pinning and deleting the sample.
  const write = await f.pool.connect();
  const attempts: Array<Response | Promise<Response>> = [];
  const waitForLock = async (table: string, mode: string) => {
    await t.waitFor(async () => {
      const waiting = await f.pool.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE application_name = $1 AND wait_event_type = 'Lock'
           AND query LIKE $2 AND query LIKE $3`,
        [f.schema, '%FROM ' + table + ' %', '%FOR ' + mode + '%'],
      );
      assert.ok(waiting.rowCount, 'expected a blocked ' + mode + ' on ' + table);
    }, { timeout: 3000, interval: 25 });
  };
  try {
    await write.query('BEGIN');
    await acquireWriteGrantLock(write, sample.id, f.actors.member!.user.id, 'member', sampleBoard.id);
    await acquireWritableProjectContextLock(write, sample.id, sampleBoard.id);
    // Pin holds membership and grant while waiting for the member's board write.
    const pinAttempt = pin(sampleBoard.id, 'member');
    attempts.push(pinAttempt);
    await waitForLock('boards', 'SHARE');
    const removeAttempt = f.request('DELETE', '/projects/' + sample.id, 'owner', { name: 'Pin Sample' });
    attempts.push(removeAttempt);
    await waitForLock('project_memberships', 'UPDATE');
    await write.query('COMMIT');
    const [pinOut, removeOut] = await Promise.all([pinAttempt, removeAttempt]);
    assert.equal(pinOut.status, 200, await pinOut.clone().text());
    assert.equal(removeOut.status, 200, await removeOut.clone().text());
  } finally {
    await write.query('ROLLBACK').catch(() => {});
    write.release();
    await Promise.allSettled(attempts);
  }
  assert.equal((await f.pool.query('SELECT 1 FROM pinned_boards WHERE project_id = $1', [sample.id])).rowCount, 0);
  assert.equal((await f.pool.query('SELECT 1 FROM projects WHERE id = $1', [sample.id])).rowCount, 0);
});

test('pinned boards routes require a live browser session (never PAT or OAuth bearer)', async (t) => {
  const f = await routeAuthFixture(t);
  const credentials: Record<string, string>[] = [
    {},
    { cookie: `flowboard_session=${f.actors.expired!.session.id}` },
    { authorization: `Bearer ${f.pat.token}` },
    { authorization: `Bearer ${(await f.hosted()).accessToken}` },
  ];
  for (const headers of credentials) {
    for (const [method, path] of [
      ['GET', '/api/v1/me/pinned-boards'],
      ['PUT', '/api/v1/me/pinned-boards/brd'],
      ['DELETE', '/api/v1/me/pinned-boards/brd'],
    ] as const) {
      const response = await f.app.request(`http://localhost${path}`, {
        method,
        headers: { ...headers, origin: 'http://localhost' },
      });
      assert.equal(response.status, headers.authorization === `Bearer ${f.pat.token}` ? 403 : 401, `${method} ${path}`);
    }
  }
});
