import assert from 'node:assert/strict';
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
    const names = [saveUserName(viewer.id, 'Orla', 'Finch', slow), updateUserProfile(viewer.id, { displayName: 'Orla Finch' }, f.pool), createPersonalAccessToken(f.pool, { userId: viewer.id, name: 'Late', scopes: ['projects:read'], expiresInDays: 1 })].map((change) => assert.rejects(change, /authentication session/));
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
