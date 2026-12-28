import assert from 'node:assert/strict';
import test from 'node:test';
import { accountSummary, checkOwner, removeAccount } from '../../../scripts/lib/account-removal.mjs';

function fakeClient({owns = true, projects = 1, validManager = true, fail = ''} = {}) {
  const log = [];
  return {
    log,
    async query(statement, values) {
      const sql = statement.replace(/\s+/g,' ').trim();
      log.push({sql,values});
      if (fail && sql.includes(fail)) throw new Error('Simulated interruption');
      if (sql.startsWith('SELECT id FROM users WHERE lower')) return {rows:[{id:'old'}]};
      if (sql.includes('p.name, p.archived')) return {rows:owns ? [{id:'a',name:'A',workspace_id:'ws'}] : []};
      if (sql.includes('SELECT g.id,')) return {rows:[{id:'hook',project_id:'a'}]};
      if (sql.includes(' AS active')) return {rows:[{active:projects,total:projects}]};
      if (sql.startsWith('SELECT project_id FROM project_memberships')) return {rowCount:validManager ? 1 : 0};
      return {rowCount:1, rows:[{n:1}]};
    },
  };
}

const email = 'former@example.test';
const successor = {id:'replacement', email:'replacement@example.test'};
test('a preview only reads, reports hooks and rejects self, non-manager and over-quota successors', async () => {
  const db = fakeClient();
  const summary = await accountSummary(db,email);
  assert.equal(summary.hooks[0].id, 'hook');
  assert.ok(db.log.every(entry => entry.sql.startsWith('SELECT')));
  await assert.rejects(checkOwner(db,summary,{id:'old'}), /different/);
  await assert.rejects(checkOwner(fakeClient({validManager:false}),summary,successor), /must manage/);
  await assert.rejects(checkOwner(fakeClient({projects:4}),summary,successor), /allowance/);
});

test('suspension transfers the named workspace, disconnects hooks and revokes access in one transaction', async () => {
  const db = fakeClient();
  const preview = await accountSummary(db,email);
  await removeAccount(db,email,{suspend:true,successor,preview});
  const sql = db.log.map(entry => entry.sql).join('\n');
  assert.deepEqual(db.log.find(entry => entry.sql.startsWith('UPDATE workspaces')).values,['old','replacement',['ws']]);
  for (const table of ['sessions','personal_access_tokens','mcp_oauth_connections','mcp_oauth_authorization_requests']) {
    assert.ok(sql.includes('DELETE FROM ' + table + ' WHERE user_id'));
  }
  assert.match(sql,/UPDATE project_github_connections SET status='disconnected'/);
  assert.match(sql,/UPDATE project_memberships SET status = 'removed'/);
  assert.match(sql,/UPDATE users SET suspended_at=/);
  assert.doesNotMatch(sql,/UPDATE users SET email/);
  assert.equal(db.log.at(-1).sql,'COMMIT');
});

test('a changed preview or a failed hook disconnect rolls back ownership and credentials', async () => {
  const stale = fakeClient();
  const preview = await accountSummary(stale,email);
  await assert.rejects(removeAccount(stale,email,{suspend:true,successor,preview:{...preview,projects:999}}), /changed/);
  assert.equal(stale.log.at(-1).sql,'ROLLBACK');
  const db = fakeClient({fail:'UPDATE project_github_connections'});
  await assert.rejects(removeAccount(db,email,{suspend:true,successor}), /interruption/);
  assert.equal(db.log.at(-1).sql,'ROLLBACK');
  assert.ok(!db.log.some(entry => entry.sql==='COMMIT'));
});
