import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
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
  await f.pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())`, [member.id]);
  await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at) VALUES('inv_1','prj','ws',$1,'member','h',$2,'pending',NOW()+INTERVAL '1 day',NOW(),NOW())`, [email.toUpperCase(), f.actors.owner!.user.id]);
  const client = new pg.Client({ connectionString: importTestDatabaseUrl(), options: `-c search_path=${(await f.pool.query('SELECT current_schema() AS s')).rows[0].s}` });
  await client.connect(); t.after(() => client.end());

  await assert.rejects(removeAccount(client, f.actors.owner!.user.email), /still owns 1 project: Retention/);
  await assert.rejects(removeAccount(client, 'nobody@example.invalid'), /no account/);
  assert.equal((await f.request('GET', '/session', 'owner')).status, 200, 'a refusal changes nothing');
  const before = await accountSummary(client, ` ${email.toUpperCase()} `);
  assert.deepEqual([before.owned, before.projects, before.cards, before.comments], [[], 1, 1, 1]);
  await removeAccount(client, email);

  assert.equal((await f.request('GET', '/session', 'member')).status, 401, 'signed out at once');
  const comments = (await (await f.request('GET', '/cards/card/comments', 'owner')).json() as any).data;
  const comment = (comments.items ?? comments).find((item: any) => item.body === 'Looks good to me');
  assert.equal(comment.author.displayName, 'Deleted person');
  // Look through every text and JSON column of every table, so a column added later cannot be forgotten.
  const columns = (await f.pool.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND data_type IN ('text','jsonb','character varying')`)).rows;
  assert.ok(columns.length > 80);
  for (const { t: table, c: column } of columns) {
    const { rowCount } = await f.pool.query(`SELECT 1 FROM "${table}" WHERE "${column}"::text ILIKE ANY($1) LIMIT 1`, [[`%${email}%`, '%quillon%', '%farrow%']]);
    assert.equal(rowCount, 0, `${table}.${column} still names the person`);
  }
  await assert.rejects(removeAccount(client, email), /no account/);
});
