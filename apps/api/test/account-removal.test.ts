import { hashSessionToken } from '../src/adapters/session.ts';
import { grantRuntime, unusableTables } from '../../../scripts/lib/runtime-grants.ts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { changeHostedProjects, hashHostedSecret, verifyHostedAccessToken, lockHostedOAuthCredential } from '../src/adapters/hosted-oauth.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { saveUserName, updateUserProfile } from '../src/adapters/session.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { signInWithGoogle } from '../src/adapters/google-identity.ts';
import { importTestDatabaseUrl } from './support/import-database.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
// @ts-expect-error plain script without types
import { accountSummary, removeAccount } from '../../../scripts/lib/account-removal.mjs';

test('removing an account leaves the work, and no trace of the person', async (t) => {
  const f = await lifecycleFixture(t);
  const member = f.actors.member!.user; const email = member.email; const name = 'Quillon Farrow';
  await f.pool.query('UPDATE users SET display_name=$2, first_name=$3, last_name=$4, avatar_url=$5, google_issuer=$6, google_subject=$7 WHERE id=$1',
    [member.id, name, 'Quillon', 'Farrow', 'https://lh3.googleusercontent.com/quillon', 'https://accounts.google.com', 'subject-quillon']);
  assert.equal((await f.request('POST', '/cards/card/comments', 'member', { body: 'Looks good to me' })).status, 201);
  const owner = f.actors.owner!.user;
  const mention = await f.request('POST', '/cards/card/comments', 'member', { body: `@${owner.displayName} please look`, mentions: [{ userId: owner.id, start: 0, end: owner.displayName.length + 1 }] });
  assert.equal(mention.status, 201, await mention.clone().text());
  const titles = async () => (await f.pool.query("SELECT title FROM notifications WHERE user_id=$1 AND type='mention' ORDER BY title", [owner.id])).rows.map((row) => row.title);
  assert.deepEqual(await titles(), [`${name} mentioned you on a card`]);
  await f.pool.query(`INSERT INTO notifications(id,workspace_id,project_id,user_id,type,title,body,link,read,created_at) VALUES('not_old','ws','prj',$1,'mention',$2,'old','/x',FALSE,NOW()),('not_else','ws','prj',$1,'mention','Tom Hill mentioned you on a card','old','/x',FALSE,NOW())`, [owner.id, `${name} mentioned you on a card`]);
  await f.pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())`, [member.id]);
  await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at) VALUES('inv_1','prj','ws',$1,'member','h',$2,'pending',NOW()+INTERVAL '1 day',NOW(),NOW())`, [email.toUpperCase(), f.actors.owner!.user.id]);
  await f.pool.query(`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at) VALUES('out_1','ws','prj','invitation.created',$1,'pending',0,NOW()+INTERVAL '1 hour',NOW())`, [JSON.stringify({ invitationId: 'inv_1', email, rawToken: 'secret-link' })]);
  await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at) VALUES('inv_2','prj','ws','new@else.example','member','h2',$1,'pending',NOW()+INTERVAL '1 day',NOW(),NOW())`, [member.id]);
  await f.pool.query(`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at) VALUES('out_2','ws','prj','invitation.created',$1,'pending',0,NOW()+INTERVAL '1 hour',NOW())`, [JSON.stringify({ invitationId: 'inv_2', email: 'new@else.example', inviterName: name })]);
  // The Owner's invitation, sent again by this person while email was down: only the waiting email knows that.
  await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at) VALUES('inv_3','prj','ws','third@else.example','member','h3',$1,'pending',NOW()+INTERVAL '1 day',NOW(),NOW())`, [owner.id]);
  await f.pool.query(`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at) VALUES('out_3','ws','prj','invitation.created',$1,'pending',0,NOW()+INTERVAL '1 hour',NOW())`, [JSON.stringify({ invitationId: 'inv_3', email: 'third@else.example', inviterName: name })]);
  // One preview still open, one import finished, one row whose only trace is an error message.
  for (const [id, state] of [['imp_open', 'ready'], ['imp_done', 'committed'], ['imp_bad', 'invalid'], ['imp_other', 'ready']]) await f.pool.query(`INSERT INTO card_imports(id,workspace_id,project_id,board_id,default_column_id,uploader_id,state,preview_digest,expires_at,created_at,updated_at)
    VALUES($1,'ws','prj','brd','col',$2,$3,'digest',NOW()+INTERVAL '1 day',NOW(),NOW())`, [id, f.actors.owner!.user.id, state]);
  for (const [id, emails, errors] of [['imp_open', [email.toUpperCase()], '[]'], ['imp_done', [email], '[]'], ['imp_bad', null, JSON.stringify([{ message: `Bad address ${email}` }])], ['imp_other', ['someone@else.example'], '[]']]) await f.pool.query(`INSERT INTO card_import_rows(id,import_id,row_number,external_id,title,assignee_emails,errors,outcome,created_at)
    VALUES($1||'_row',$1,2,'X','A row',$2,$3,'new',NOW())`, [id, emails, errors]);
  const client = new pg.Client({ connectionString: importTestDatabaseUrl(), options: `-c search_path=${(await f.pool.query('SELECT current_schema() AS s')).rows[0].s}` });
  await client.connect(); t.after(() => client.end());

  await assert.rejects(removeAccount(client, f.actors.owner!.user.email), /still owns 1 project: Retention/);
  await assert.rejects(removeAccount(client, 'nobody@example.invalid'), /no account/);
  assert.equal((await f.request('GET', '/session', 'owner')).status, 200, 'a refusal changes nothing');
  const before = await accountSummary(client, ` ${email.toUpperCase()} `);
  assert.deepEqual([before.owned, before.projects, before.cards, before.comments], [[], 1, 1, 2]);
  // Someone creating a project at this moment holds the same lock. The removal waits, then sees the project and stops.
  const other = await f.pool.connect(); let owned: string;
  try {
    await other.query('BEGIN'); await other.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fb:quota:user:${member.id}`]);
    const removal = removeAccount(client, email); const refused = assert.rejects(removal, /still owns 1 project: Just made/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    owned = 'ws_new'; await f.pool.query(`INSERT INTO workspaces(id,name,owner_id,timezone,created_at,updated_at) VALUES($1,'Mine',$2,'UTC',NOW(),NOW())`, [owned, member.id]).catch((error) => { throw error; });
    await f.pool.query(`INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES('prj_new',$1,'Just made',NOW(),NOW())`, [owned]);
    await other.query('COMMIT'); await refused;
  } finally { other.release(); }
  await f.pool.query("DELETE FROM projects WHERE id='prj_new'"); await f.pool.query('DELETE FROM workspaces WHERE id=$1', [owned]);
  await f.pool.query("INSERT INTO request_forms(board_id) VALUES ('brd')");
  await f.pool.query("INSERT INTO board_requests(card_id,board_id,requester,original_title) VALUES ('card','brd',$1,'private')",[member.id]);
  await f.pool.query("INSERT INTO daily_summary(user_id,timezone) VALUES ($1,'UTC')",[member.id]);
  await f.pool.query("UPDATE cards SET approval=$1 WHERE id='card'",[{status:'changes',approverId:member.id,requesterId:owner.id}]);
  // The other order: the removal gets the lock first. A project create and a Google sign-in that were already under way must then give up.
  const profile = { subject: 'subject-quillon', email, displayName: name, avatarUrl: 'https://lh3.googleusercontent.com/quillon', firstName: 'Quillon', lastName: 'Farrow' };
  const gate = await f.pool.connect(); const google = await f.pool.connect();
  const waiting = async (n: number) => { for (let i = 0; i < 100; i += 1) { if (Number((await gate.query("SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objid = (hashtext($1)::bigint & 4294967295)::oid", [`fb:quota:user:${member.id}`])).rows[0].n) >= n) return; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`${n} never waited`); };
  try {
    await gate.query('BEGIN'); await gate.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fb:quota:user:${member.id}`]);
    const removal = removeAccount(client, email); await waiting(1);
    const create = f.request('POST', '/projects', 'member', { name: 'Orphan' }); await waiting(2);
    await google.query('BEGIN'); const signIn = assert.rejects(signInWithGoogle(google, profile, null), /account recovery/); await waiting(3);
    await gate.query('COMMIT'); await removal;
    assert.equal((await f.pool.query('SELECT * FROM board_requests')).rowCount,0);
    assert.equal((await f.pool.query('SELECT * FROM daily_summary')).rowCount,0);
    assert.equal((await f.pool.query("SELECT approval FROM cards WHERE id='card'")).rows[0].approval,null);
    assert.deepEqual(await titles(), ['Deleted person mentioned you on a card', 'Someone mentioned you on a card', 'Tom Hill mentioned you on a card']);
    assert.equal((await create).status, 401); await signIn; await google.query('ROLLBACK');
  } finally { gate.release(); google.release(); }
  assert.equal((await f.pool.query("SELECT 1 FROM projects WHERE name='Orphan'")).rowCount, 0);
  assert.equal((await f.pool.query('SELECT 1 FROM sessions WHERE user_id=$1', [member.id])).rowCount, 0);
  assert.deepEqual((await f.pool.query('SELECT id, state FROM card_imports ORDER BY id')).rows, [{ id: 'imp_bad', state: 'expired' }, { id: 'imp_done', state: 'committed' }, { id: 'imp_open', state: 'expired' }, { id: 'imp_other', state: 'ready' }]);
  assert.equal((await f.pool.query("SELECT title FROM card_import_rows WHERE import_id='imp_other'")).rows[0].title, 'A row', 'other imports are untouched');
  const mail = (await f.pool.query("SELECT status, payload FROM outbox WHERE id='out_1'")).rows[0];
  assert.deepEqual((await f.pool.query("SELECT status, payload FROM outbox WHERE id='out_2'")).rows[0], { status: 'pending', payload: { invitationId: 'inv_2', email: 'new@else.example', inviterName: '' } }, 'the invitation itself is still sent');
  assert.deepEqual([mail.status, mail.payload], ['failed', { invitationId: 'inv_1' }]);

  assert.equal((await f.request('GET', '/session', 'member')).status, 401, 'signed out at once');
  const comments = (await (await f.request('GET', '/cards/card/comments', 'owner')).json() as any).data;
  const comment = (comments.items ?? comments).find((item: any) => item.body === 'Looks good to me');
  assert.equal(comment.author.displayName, 'Deleted person');
  // Look through every text and JSON column of every table, so a column added later cannot be forgotten.
  const columns = (await f.pool.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND data_type IN ('text','jsonb','character varying','ARRAY')`)).rows;
  assert.ok(columns.length > 80);
  for (const { t: table, c: column } of columns) {
    const { rowCount } = await f.pool.query(`SELECT 1 FROM "${table}" WHERE "${column}"::text ILIKE ANY($1) LIMIT 1`, [[`%${email}%`, '%quillon%', '%farrow%']]);
    assert.equal(rowCount, 0, `${table}.${column} still names the person`);
  }
  await assert.rejects(removeAccount(client, email), /no account/);

  // A name change and a comment that were waiting for the removal must not bring the name back.
  const viewer = f.actors.viewer!.user; const holder = await f.pool.connect(); const slow = await f.pool.connect();
  await f.pool.query("UPDATE users SET display_name='Orla Finch' WHERE id=$1", [viewer.id]);
  try {
    await holder.query('BEGIN'); await holder.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [viewer.id]);
    const names = [saveUserName(viewer.id, 'Orla', 'Finch', slow), updateUserProfile(viewer.id, { displayName: 'Orla Finch' }, f.pool), createPersonalAccessToken(f.pool, { userId: viewer.id, name: 'Late', projectId: 'prj', scopes: ['projects:read'], expiresInDays: 1 })].map((change) => assert.rejects(change, /authentication session/));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await holder.query("UPDATE users SET display_name='Deleted person', email='deleted-x@deleted.invalid' WHERE id=$1", [viewer.id]);
    await holder.query('COMMIT'); await Promise.all(names);
  } finally { holder.release(); slow.release(); }
  assert.equal((await f.pool.query('SELECT display_name FROM users WHERE id=$1', [viewer.id])).rows[0].display_name, 'Deleted person');

  let tries = 0;
  const jammed = { query: async (sql: string) => { if (sql === 'BEGIN') tries += 1; if (/FROM users/.test(sql)) throw Object.assign(new Error('deadlock'), { code: '40P01' }); return { rows: [] }; } };
  await assert.rejects(removeAccount(jammed, 'x@y.example'), { code: '40P01' });
  assert.equal(tries, 3, 'tried again twice, then said so');
});


test('suspension requires an eligible successor, ends access and preserves history', async t => {
  const fixture = await lifecycleFixture(t);
  const {pool, actors} = fixture;
  const client = await pool.connect();
  const owner = actors.owner!.user;
  const manager = actors.manager!.user;
  try {
    const preview = await accountSummary(client, owner.email);
    assert.ok(preview.owned.some((p: {id:string}) => p.id === 'prj'));
    await assert.rejects(removeAccount(client, owner.email, {suspend:true, preview}), /still owns/);
    await assert.rejects(removeAccount(client, owner.email, {suspend:true, preview, successor:actors.viewer!.user}), /must manage/);
    assert.equal((await fixture.request('GET','/session','owner')).status, 200);
    await removeAccount(client, owner.email, {suspend:true, preview, successor:manager});
    assert.equal((await fixture.request('GET','/session','owner')).status, 401);
    const saved = (await pool.query('SELECT display_name,email,suspended_at FROM users WHERE id=$1',[owner.id])).rows[0];
    assert.equal(saved.display_name, owner.displayName);
    assert.equal(saved.email, owner.email);
    assert.ok(saved.suspended_at);
    assert.equal((await pool.query("SELECT owner_id FROM workspaces WHERE id='ws'")).rows[0].owner_id,manager.id);
    assert.equal((await fixture.request('GET','/boards/brd','manager')).status,200);
  } finally { client.release(); }
});

test('suspending or removing an account preserves settled invitation outbox rows', async t => {
  const f = await lifecycleFixture(t);
  const { pool, actors } = f;
  const client = await pool.connect();
  const owner = actors.owner!.user;
  const member = actors.member!.user;
  const viewer = actors.viewer!.user;
  try {
    for (const [id, email] of [['inv_del', member.email], ['inv_fail', member.email], ['inv_pend', member.email], ['inv_proc', member.email], ['inv_v_del', viewer.email], ['inv_v_pend', viewer.email]] as const) {
      await pool.query(
        `INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at)
         VALUES($1,'prj','ws',$2,'member',$3,$4,'pending',NOW()+INTERVAL '1 day',NOW(),NOW())`,
        [id, email, `hash_${id}`, owner.id],
      );
    }
    const oldSettled = new Date('2026-01-15T00:00:00.000Z');
    await pool.query(
      `INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,settled_at,created_at) VALUES
       ('out_del','ws','prj','invitation.created',$1,'delivered',0,NOW(),$5,$5),
       ('out_fail','ws','prj','invitation.created',$2,'failed',1,NOW(),$5,$5),
       ('out_pend','ws','prj','invitation.created',$3,'pending',0,NOW()+INTERVAL '1 hour',NULL,NOW()),
       ('out_proc','ws','prj','invitation.created',$4,'processing',0,NOW()+INTERVAL '1 hour',NULL,NOW()),
       ('out_v_del','ws','prj','invitation.created',$6,'delivered',0,NOW(),$5,$5),
       ('out_v_pend','ws','prj','invitation.created',$7,'pending',0,NOW()+INTERVAL '1 hour',NULL,NOW())`,
      [
        JSON.stringify({ invitationId: 'inv_del', providerMessageId: 'msg-123' }),
        JSON.stringify({ invitationId: 'inv_fail' }),
        JSON.stringify({ invitationId: 'inv_pend', email: member.email, token: 'secret-pend' }),
        JSON.stringify({ invitationId: 'inv_proc', email: member.email, token: 'secret-proc' }),
        oldSettled.toISOString(),
        JSON.stringify({ invitationId: 'inv_v_del', providerMessageId: 'msg-v-1' }),
        JSON.stringify({ invitationId: 'inv_v_pend', email: viewer.email, token: 'secret-v-pend' }),
      ],
    );

    await removeAccount(client, member.email, { suspend: true });
    const afterSuspend = new Map((await pool.query(
      "SELECT id, status, payload, settled_at FROM outbox WHERE id IN ('out_del','out_fail','out_pend','out_proc')",
    )).rows.map((row) => [row.id, row]));
    assert.equal(afterSuspend.get('out_del').status, 'delivered');
    assert.deepEqual(afterSuspend.get('out_del').payload, { invitationId: 'inv_del', providerMessageId: 'msg-123' });
    assert.equal(new Date(afterSuspend.get('out_del').settled_at).getTime(), oldSettled.getTime());
    assert.equal(afterSuspend.get('out_fail').status, 'failed');
    assert.deepEqual(afterSuspend.get('out_fail').payload, { invitationId: 'inv_fail' });
    assert.equal(new Date(afterSuspend.get('out_fail').settled_at).getTime(), oldSettled.getTime());
    assert.equal(afterSuspend.get('out_pend').status, 'failed');
    assert.deepEqual(afterSuspend.get('out_pend').payload, { invitationId: 'inv_pend' });
    assert.equal(afterSuspend.get('out_proc').status, 'failed');
    assert.deepEqual(afterSuspend.get('out_proc').payload, { invitationId: 'inv_proc' });

    await removeAccount(client, viewer.email);
    const afterRemove = new Map((await pool.query(
      "SELECT id, status, payload, settled_at FROM outbox WHERE id IN ('out_v_del','out_v_pend')",
    )).rows.map((row) => [row.id, row]));
    assert.equal(afterRemove.get('out_v_del').status, 'delivered');
    assert.deepEqual(afterRemove.get('out_v_del').payload, { invitationId: 'inv_v_del', providerMessageId: 'msg-v-1' });
    assert.equal(new Date(afterRemove.get('out_v_del').settled_at).getTime(), oldSettled.getTime());
    assert.equal(afterRemove.get('out_v_pend').status, 'failed');
    assert.deepEqual(afterRemove.get('out_v_pend').payload, { invitationId: 'inv_v_pend' });
  } finally { client.release(); }
});

test('account removal respects env limits, ignores sample projects, disconnects only secret_set_by hooks, and audits changes', async t => {
  const f = await lifecycleFixture(t);
  const { pool, actors } = f;
  const client = await pool.connect();
  const owner = actors.owner!.user;
  const manager = actors.manager!.user;
  const member = actors.member!.user;
  const outsider = actors.outsider!.user;
  try {
    // Sample projects owned by member and outsider must not block suspension or permanent removal.
    await pool.query("INSERT INTO workspaces(id,name,timezone,owner_id,created_at,updated_at) VALUES('ws_mem','Member','UTC',$1,NOW(),NOW()),('ws_out','Outsider','UTC',$2,NOW(),NOW())", [member.id, outsider.id]);
    await pool.query("INSERT INTO projects(id,workspace_id,name,is_sample,created_at,updated_at) VALUES('smp_mem','ws_mem','Sample M',TRUE,NOW(),NOW()),('smp_out','ws_out','Sample O',TRUE,NOW(),NOW())");
    const memberSummary = await accountSummary(client, member.email);
    assert.deepEqual(memberSummary.owned, []);
    assert.equal(memberSummary.samples.length, 1);
    await removeAccount(client, member.email, { suspend: true, preview: memberSummary });
    await removeAccount(client, outsider.email);

    // Owner owns 4 real projects managed by manager.
    for (const [id, name] of [['prj2', 'Second'], ['prj3', 'Third'], ['prj4', 'Fourth']] as const) {
      await pool.query('INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES($1,$2,$3,NOW(),NOW())', [id, 'ws', name]);
      await pool.query("INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at) VALUES($1,$2,'ws',$3,'manager','active',NOW(),NOW())", [`pm_mgr_${id}`, id, manager.id]);
    }
    const hookOwnSecret = `ghc_${crypto.randomUUID()}`;
    const hookRotated = `ghc_${crypto.randomUUID()}`;
    const salt = 'a'.repeat(64);
    const keyId = 'b'.repeat(16);
    await pool.query(
      `INSERT INTO project_github_connections(id,workspace_id,project_id,secret_salt,secret_key_id,secret_set_by,created_by)
       VALUES($1,'ws','prj',$3,$4,$5,$5),($2,'ws','prj2',$3,$4,$6,$5)`,
      [hookOwnSecret, hookRotated, salt, keyId, owner.id, manager.id],
    );

    const preview = await accountSummary(client, owner.email);
    assert.deepEqual(preview.hooks.map((h: { id: string }) => h.id), [hookOwnSecret]);
    assert.deepEqual(preview.otherHooks.map((h: { id: string }) => h.id), [hookRotated]);

    await assert.rejects(
      removeAccount(client, owner.email, { suspend: true, preview, successor: manager, env: { FB_LIMIT_OWNED_PROJECTS: '3', FB_LIMIT_OWNED_PROJECTS_TOTAL: '20' } }),
      /\(3 active, 20 total\)/,
    );
    await removeAccount(client, owner.email, { suspend: true, preview, successor: manager, env: { FB_LIMIT_OWNED_PROJECTS: '4', FB_LIMIT_OWNED_PROJECTS_TOTAL: '20' } });

    const hooks = new Map((await pool.query('SELECT id, status, secret_salt, secret_key_id FROM project_github_connections')).rows.map((r) => [r.id, r]));
    assert.equal(hooks.get(hookOwnSecret).status, 'disconnected');
    assert.equal(hooks.get(hookOwnSecret).secret_salt, null);
    assert.equal(hooks.get(hookOwnSecret).secret_key_id, null);
    assert.equal(hooks.get(hookRotated).status, 'active');

    const transfers = (await pool.query("SELECT project_id, actor_id, visibility_scope, safe_changes FROM activity_log WHERE action='project_ownership_transferred' ORDER BY project_id")).rows;
    assert.deepEqual(transfers.map((r) => r.project_id), ['prj', 'prj2', 'prj3', 'prj4']);
    for (const row of transfers) {
      assert.equal(row.actor_id, manager.id);
      assert.equal(row.visibility_scope, 'project');
      assert.equal(row.safe_changes.fromOwnerId, owner.id);
      assert.equal(row.safe_changes.toOwnerId, manager.id);
      assert.equal(row.safe_changes.reason, 'account_suspended');
    }
    const disconnects = (await pool.query("SELECT project_id, actor_id, visibility_scope, safe_changes FROM activity_log WHERE action='github_disconnected'")).rows;
    assert.equal(disconnects.length, 1);
    assert.equal(disconnects[0].project_id, 'prj');
    assert.equal(disconnects[0].actor_id, owner.id);
    assert.equal(disconnects[0].visibility_scope, 'project');
    assert.equal(disconnects[0].safe_changes.connectionId, hookOwnSecret);
    assert.equal(disconnects[0].safe_changes.reason, 'account_suspended');
  } finally { client.release(); }
});

test('suspend keeps approval metadata while permanent removal clears approval and bumps snapshot_version', async t => {
  const f = await lifecycleFixture(t);
  const { pool, actors } = f;
  const client = await pool.connect();
  const owner = actors.owner!.user;
  const member = actors.member!.user;
  const viewer = actors.viewer!.user;
  try {
    const approval = { status: 'pending', approverId: member.id, requesterId: owner.id };
    await pool.query("INSERT INTO request_forms(board_id) VALUES ('brd')");
    await pool.query("INSERT INTO board_requests(card_id,board_id,requester,original_title) VALUES ('card','brd',$1,'private')", [member.id]);
    await pool.query("INSERT INTO daily_summary(user_id,timezone) VALUES ($1,'UTC')", [member.id]);
    await pool.query("UPDATE cards SET approval=$1 WHERE id='card'", [approval]);
    const beforeBoard = Number((await pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version);
    const beforeCard = Number((await pool.query("SELECT version FROM cards WHERE id='card'")).rows[0].version);

    await removeAccount(client, member.email, { suspend: true });
    assert.equal((await f.request('GET', '/session', 'member')).status, 401);
    assert.deepEqual((await pool.query("SELECT approval FROM cards WHERE id='card'")).rows[0].approval, approval);
    assert.equal((await pool.query('SELECT 1 FROM board_requests WHERE requester=$1', [member.id])).rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM daily_summary WHERE user_id=$1', [member.id])).rowCount, 1);
    assert.equal(Number((await pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version), beforeBoard);

    await removeAccount(client, member.email);
    const afterCard = (await pool.query("SELECT approval, version FROM cards WHERE id='card'")).rows[0];
    assert.equal(afterCard.approval, null);
    assert.equal(Number(afterCard.version), beforeCard + 1);
    assert.equal(Number((await pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version), beforeBoard + 1);
    assert.equal((await pool.query('SELECT 1 FROM board_requests WHERE requester=$1', [member.id])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM daily_summary WHERE user_id=$1', [member.id])).rowCount, 0);

    // Removing a user with no approvals does not bump boards.snapshot_version unnecessarily.
    const snapAfter = Number((await pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version);
    await removeAccount(client, viewer.email);
    assert.equal(Number((await pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version), snapAfter);
  } finally { client.release(); }
});

test('0047 and the upgrade helper keep the runtime login restricted through both grant triggers', async t => {
  const { pool, actors, schema } = await lifecycleFixture(t, 46, true);
  const role = (await pool.query('SELECT current_user AS login')).rows[0].login;
  const admin = new pg.Pool({ connectionString: importTestDatabaseUrl(), options: `-c search_path=${schema}` });
  t.after(() => admin.end());
  await runMigrations(admin);
  const table = 'mcp_oauth_connection_projects';
  const usable = async () => assert.ok(!(await unusableTables(admin, schema, role)).includes(table));
  await usable();
  await admin.query(`REVOKE UPDATE (added_at) ON ${table} FROM "${role}"`);
  assert.ok((await unusableTables(admin, schema, role)).includes(table));
  await grantRuntime(admin, schema, table, role);
  await usable();
  // Repair a previous broad upgrade as well as a missing column grant.
  await admin.query(`GRANT UPDATE ON ${table} TO "${role}"`);
  assert.ok((await unusableTables(admin, schema, role)).includes(table));
  await grantRuntime(admin, schema, table, role);
  await usable();
  await pool.query(`INSERT INTO mcp_oauth_connections(id,user_id,project_id,client_id,client_name,resource,scopes)
    VALUES ('restricted',$1,'prj','client','Test','resource','{projects:read}')`, [actors.owner!.user.id]);
  const token = 'flw_mcp_access_' + 'a'.repeat(64);
  await pool.query(`INSERT INTO mcp_oauth_access_tokens(id,token_hash,connection_id,resource,scopes)
    VALUES ('access',$1,'restricted','resource','{projects:read}')`, [hashHostedSecret(token)]);
  const principal = await verifyHostedAccessToken(pool, token, 'resource');
  assert.ok(principal);
  await pool.query("INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES('also','ws','Also',now(),now())");
  const edit = (projectIds:string[]) => changeHostedProjects(pool, {
    connectionId:principal.connectionId, userId:principal.actor.id, sessionHash:hashSessionToken(actors.owner!.session.id),
    googleEmailSession:false, projectIds,
  });
  await edit(['prj','also']);
  await edit(['prj']);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockHostedOAuthCredential(client, {connectionId:principal.connectionId, accessTokenId:principal.accessTokenId,
      userId:principal.actor.id, projectId:'prj', requiredScope:'projects:read', resource:'resource'});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  for (const column of ['project_id','connection_id']) {
    await assert.rejects(pool.query(`UPDATE ${table} SET ${column}=${column}`), {code:'42501'});
  }
  await pool.query(`DELETE FROM ${table} WHERE connection_id='restricted'`);
  assert.equal((await pool.query("SELECT revocation_reason FROM mcp_oauth_connections WHERE id='restricted'")).rows[0].revocation_reason,'no_projects');
  assert.equal(await verifyHostedAccessToken(pool, token, 'resource'), null);
  assert.equal((await pool.query('SELECT FROM mcp_oauth_access_tokens')).rowCount,0);
});

test('account removal cascades all selections and credentials for a shared connection', async t => {
  const { pool, actors } = await lifecycleFixture(t);
  const member = actors.member!.user;
  await pool.query(`INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES ('second','ws','Second',now(),now());
    INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at)
      SELECT 'second_member','second','ws',user_id,'member','active',now(),now() FROM project_memberships WHERE id='pm_member'`);
  await pool.query(`INSERT INTO mcp_oauth_connections(id,user_id,project_id,client_id,client_name,resource,scopes)
    VALUES ('multi',$1,'prj','client','Test','resource','{projects:read}')`, [member.id]);
  await pool.query(`INSERT INTO mcp_oauth_connection_projects VALUES ('multi','second',now());
    INSERT INTO mcp_oauth_access_tokens(id,token_hash,connection_id,resource,scopes)
    VALUES ('access',repeat('a',64),'multi','resource','{projects:read}')`);
  const client = await pool.connect();
  try { await removeAccount(client, member.email); } finally { client.release(); }
  for (const table of ['connections','connection_projects','access_tokens']) {
    assert.equal((await pool.query(`SELECT FROM mcp_oauth_${table}`)).rowCount,0);
  }
  assert.equal((await pool.query('SELECT FROM projects')).rowCount,2);
});
