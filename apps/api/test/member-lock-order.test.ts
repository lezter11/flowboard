import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import pg from 'pg';
import { runMigrations } from '../src/adapters/migrations.ts';
import { createApp } from '../src/http/app.ts';
import { getPool, closePool, setGlobalPool } from '../src/adapters/postgres.ts';
import { createSession } from '../src/adapters/session.ts';
import { removeProjectMember, updateProjectMember } from '../src/adapters/members.ts';
import { waitForBlockedQuery } from './support/lock-wait.ts';

// Validate the standard isolated test database URL before switching search_path.
getPool();
const schema = `member_lock_order_${process.pid}_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 6, options: `-c search_path=${schema}` });
setGlobalPool(pool);

const app = createApp(async () => {}, {
  pool,
  rateLimiter: () => ({ limit: async () => ({ success: true }) }),
  windowCounter: () => ({ consume: async () => ({ count: 1, retryAfterSeconds: 60 }) }),
});

let ownerCookie = '';
const ownerActor = {
  id: 'mlo_owner',
  email: 'owner@member-lock.test',
  displayName: 'Lock Owner',
  avatarUrl: null,
};

before(async () => {
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await runMigrations(pool);
  await pool.query(
    `INSERT INTO users(id,email,display_name,created_at,updated_at)
     VALUES('mlo_owner','owner@member-lock.test','Lock Owner',now(),now()),
           ('mlo_target','target@member-lock.test','Lock Target',now(),now())`,
  );
  await pool.query(
    `INSERT INTO workspaces(id,name,timezone,owner_id,created_at,updated_at)
     VALUES('mlo_ws','Lock WS','UTC','mlo_owner',now(),now())`,
  );
  await pool.query(
    `INSERT INTO projects(id,workspace_id,name,created_at,updated_at)
     VALUES('mlo_proj','mlo_ws','Lock Project',now(),now())`,
  );
  ownerCookie = `flowboard_session=${(await createSession('mlo_owner', 24, pool)).id}`;
});

beforeEach(async () => {
  await pool.query('DELETE FROM activity_log');
  await pool.query('DELETE FROM idempotency_receipts');
  await pool.query('DELETE FROM project_invitations');
  await pool.query('DELETE FROM project_memberships');
  await pool.query(
    `INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,version,created_at,updated_at)
     VALUES('mlo_pm','mlo_proj','mlo_ws','mlo_target','member','active',1,now(),now())`,
  );
  await pool.query(
    `INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at)
     VALUES('mlo_inv','mlo_proj','mlo_ws','target@member-lock.test','member',$1,'mlo_owner','pending',now()+interval '7 days',now(),now())`,
    [crypto.randomBytes(32).toString('hex')],
  );
});

after(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await closePool();
});

for (const mode of ['delete-route', 'patch-route', 'delete-adapter', 'patch-adapter'] as const) {
  test(`${mode} locks users before project_memberships so account removal cannot deadlock`, async () => {
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      // Mirror scripts/lib/account-removal.mjs: lock users FOR UPDATE before memberships.
      await holder.query("SELECT id FROM users WHERE id = 'mlo_target' FOR UPDATE");

      const operation = mode === 'delete-route'
        ? app.request('http://localhost/api/v1/projects/mlo_proj/members/mlo_target', {
            method: 'DELETE',
            headers: { cookie: ownerCookie, origin: 'http://localhost', 'idempotency-key': `mlo_${mode}_0001` },
          })
        : mode === 'patch-route'
          ? app.request('http://localhost/api/v1/projects/mlo_proj/members/mlo_target', {
              method: 'PATCH',
              headers: {
                cookie: ownerCookie,
                origin: 'http://localhost',
                'content-type': 'application/json',
                'idempotency-key': `mlo_${mode}_0001`,
              },
              body: JSON.stringify({ role: 'member', status: 'removed', expectedVersion: 1 }),
            })
          : mode === 'delete-adapter'
            ? removeProjectMember(pool, ownerActor, 'mlo_proj', 'mlo_target')
            : updateProjectMember(pool, ownerActor, 'mlo_proj', 'mlo_target', 'member', 'removed', 1);

      await waitForBlockedQuery(holder, '%FROM users%FOR SHARE%');

      // Because users is locked first, project_memberships must still be unlocked for account removal.
      const pmLock = await holder.query(
        "SELECT id FROM project_memberships WHERE project_id = 'mlo_proj' AND user_id = 'mlo_target' FOR UPDATE NOWAIT",
      );
      assert.equal(pmLock.rowCount, 1);

      await holder.query('COMMIT');
      const result = await operation;
      if (result instanceof Response) {
        assert.equal(result.status, 200);
      }

      const member = await pool.query<{ status: string }>(
        "SELECT status FROM project_memberships WHERE project_id = 'mlo_proj' AND user_id = 'mlo_target'",
      );
      assert.equal(member.rows[0]?.status, 'removed');

      const inv = await pool.query<{ status: string }>(
        "SELECT status FROM project_invitations WHERE id = 'mlo_inv'",
      );
      assert.equal(inv.rows[0]?.status, 'revoked');
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      holder.release();
    }
  });
}
