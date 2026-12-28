import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { changeBoardGrant } from '../src/adapters/board-grants-foundation.ts';
import { inTransaction } from '../src/adapters/github.ts';
import { moveForPull } from '../src/adapters/pr-moves.ts';
import { readPullRequestEvent } from '../src/services/github-webhook.ts';
// @ts-expect-error The operator command is a plain JavaScript module.
import { removeAccount } from '../../../scripts/lib/account-removal.mjs';
import { githubFixture, prPayload } from './support/github-fixture.ts';

test('board rules are opt-in, scoped, versioned and require management rights', async t => {
  const f = await githubFixture(t, false, true);
  const path = '/boards/brd/pr-moves';
  const input = { opened:'col2', merged:null, revision:null };
  assert.equal((await f.read(await f.request('GET',path))).opened, null);
  assert.equal((await f.request('PUT',path,'member',input)).status, 403);
  assert.equal((await f.request('PUT',path,'manager',{ ...input, opened:'col_p' })).status, 400);
  await f.read(await f.request('PUT',path,'manager',input));
  assert.equal((await f.request('PUT',path,'owner',input)).status, 409);
  await f.withholdUpdate('board_pr_moves');
  assert.equal(await f.read(await f.request('GET',path)),null);
  assert.equal((await f.request('PUT',path,'owner',input)).status,409);
});

test('signed moves wait for the last merge, deduplicate and support versioned Undo', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect();
  const title = await f.key('card');
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.pool.query(`INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,created_at,updated_at)
    VALUES('complete','ws','prj','brd','Complete','#64748b','done',2,NOW(),NOW())`);
  await f.read(await f.request('PUT','/boards/brd/pr-moves','manager',{ opened:'col2', merged:'complete', revision:null }));
  const current = async () => (await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id;
  const open = prPayload({ title, number:1 });
  await f.result(await f.deliver(connection,open));
  assert.equal(await current(),'col2');
  assert.equal(await f.result(await f.deliver(connection,open)), 'duplicate');
  await f.result(await f.deliver(connection,prPayload({ title, number:2, draft:true })));
  const finish = async (number:number) => f.result(await f.deliver(connection,prPayload({
    title, number, action:'closed', state:'closed', merged:true, at:'2026-12-26T11:00:00Z',
  })));
  await finish(1);
  assert.equal(await current(),'col2');
  await finish(2);
  assert.equal(await current(),'complete');
  const response = await f.request('GET','/cards/card/pull-requests','member');
  const { undoMove } = await response.json() as { undoMove:{ columnId:string; number:number; version:number; boardVersion:number } };
  assert.equal(undoMove.number,2);
  assert.equal(undoMove.columnId,'col2');
  await f.read(await f.request('POST','/cards/card/move-undo','member',{
    expectedVersion:undoMove.version, expectedBoardVersion:undoMove.boardVersion,
  }));
  assert.equal(await current(),'col2');
});

test('a revoked manager cannot move cards through a signed delivery', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect([], 'owner');
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.read(await f.request('PUT','/boards/brd/pr-moves','manager',{ opened:'col2', merged:null, revision:null }));
  await f.pool.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1",[f.actors.manager!.user.id]);
  await f.result(await f.deliver(connection,prPayload({ title:await f.key('card') })));
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id,'col');
});

test('a delayed delivery respects a manual move, a done card and a backward destination', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect();
  const title = await f.key('card');
  const path = '/boards/brd/pr-moves';
  const rule = await f.read(await f.request('PUT',path,'owner',{ opened:'col', merged:null, revision:null }));
  const send = async (number:number) => {
    await f.result(await f.deliver(connection,prPayload({ number, title, at:'2020-01-01T00:00:00Z' })));
    assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id,'col2');
    await f.result(await f.deliver(connection,prPayload({ title, number, action:'closed', state:'closed', at:'2020-01-02T00:00:00Z' })));
  };
  await send(1);
  await f.pool.query("UPDATE columns SET position=5 WHERE id='col'");
  await f.pool.query("UPDATE columns SET category='done' WHERE id='col2'");
  await send(2);
  await f.pool.query("UPDATE columns SET category='active' WHERE id='col2'");
  const card = (await f.pool.query("SELECT version FROM cards WHERE id='card'")).rows[0];
  const board = (await f.pool.query("SELECT structure_version FROM boards WHERE id='brd'")).rows[0];
  await f.read(await f.request('POST','/cards/card/move','owner',{
    toColumnId:'col2', previousCardId:null, nextCardId:null,
    expectedVersion:card.version, expectedBoardVersion:board.structure_version,
  }));
  await send(3);
  await f.read(await f.request('PUT',path,'owner',{ opened:null, merged:null, revision:rule.revision }));
});

test('0041 keeps ordinary links working without move settings', async t => {
  const f = await githubFixture(t,41);
  assert.equal(await f.read(await f.request('GET','/boards/brd/pr-moves')),null);
  assert.equal((await f.request('PUT','/boards/brd/pr-moves','owner',{
    opened:'col2',merged:null,revision:null,
  })).status,409);
  const connection = await f.connect();
  await f.result(await f.deliver(connection,prPayload({ title:await f.key('card') })));
  assert.equal((await f.pulls('card')).length,1);
});

test('a grant revocation wins a race with a signed PR move without losing the receipt', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect([], 'owner');
  const manager = f.actors.manager!.user.id;
  const payload = prPayload({ title:await f.key('card') });
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.read(await f.request('PUT','/boards/brd/pr-moves','manager',{ opened:'col2', merged:null, revision:null }));
  const holder = await f.pool.connect();
  try {
    await holder.query('BEGIN');
    const access = await holder.query(`SELECT b.access_revision, pg_backend_pid() AS pid
      FROM boards b JOIN board_grants g ON g.board_id=b.id
      WHERE b.id='brd' AND g.user_id=$1 FOR UPDATE OF g`,[manager]);
    const delivery = f.deliver(connection,payload);
    // Observe the actual wait before advancing the grant transaction to its board lock.
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      await holder.query('SELECT pg_stat_clear_snapshot()');
      const blocked = await holder.query(`SELECT 1 FROM pg_stat_activity
        WHERE application_name=$1 AND $2 = ANY(pg_blocking_pids(pid))`,[f.schema,access.rows[0].pid]);
      if (blocked.rowCount) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve,5));
    }
    assert.ok(waiting, 'the signed move reached the manager grant lock');
    assert.equal((await holder.query('SELECT 1 FROM github_webhook_deliveries')).rowCount,1);
    assert.equal(await changeBoardGrant(holder,'brd',f.actors.owner!.user.id,manager,false,
      BigInt(access.rows[0].access_revision)),true);
    await holder.query('COMMIT');
    assert.equal(await f.result(await delivery),'processed');
  } finally {
    await holder.query('ROLLBACK').catch(() => {});
    holder.release();
  }
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id,'col');
  assert.equal((await f.pulls('card')).length,1);
  assert.equal(await f.result(await f.deliver(connection,payload)),'duplicate');
});

test('settings forget a retired destination and remain readable after archival', async t => {
  const f = await githubFixture(t);
  const path = '/boards/brd/pr-moves';
  const rule = await f.read(await f.request('PUT',path,'owner',{ opened:'col', merged:'col2', revision:null }));
  await f.pool.query("UPDATE columns SET deleted_at=NOW(),deleted_by=$1 WHERE id='col'",[f.actors.owner!.user.id]);
  const read = await f.read(await f.request('GET',path));
  assert.equal(read.opened,null);
  assert.equal(read.revision,rule.revision);
  await f.read(await f.request('PUT',path,'owner',{ opened:null, merged:null, revision:read.revision }));
  await f.pool.query("UPDATE boards SET archived=true WHERE id='brd'");
  assert.equal((await f.request('GET',path)).status,200);
});

test('a failed card update cannot undo the signed delivery or leave a partial move', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect();
  const payload = prPayload({ title:await f.key('card') });
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.read(await f.request('PUT','/boards/brd/pr-moves','manager',{ opened:'col2', merged:null, revision:null }));
  await f.pool.query(`CREATE FUNCTION fail_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'simulated card update error'; END $$;
    CREATE TRIGGER fail_move BEFORE UPDATE OF column_id ON cards FOR EACH ROW
      WHEN (NEW.column_id IS DISTINCT FROM OLD.column_id) EXECUTE FUNCTION fail_move()`);
  assert.equal(await f.result(await f.deliver(connection,payload)),'processed');
  assert.equal(await f.result(await f.deliver(connection,payload)),'duplicate');
  assert.equal((await f.pulls('card')).length,1);
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id,'col');
  assert.equal((await f.pool.query("SELECT 1 FROM activity_log WHERE action='card_moved'")).rowCount,0);
});

test('applyPullRequest commits link without moving when board_pr_moves update privilege is withheld', async t => {
  const f = await githubFixture(t, false, true);
  const connection = await f.connect([], 'owner');
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.read(await f.request('PUT', '/boards/brd/pr-moves', 'manager', { opened: 'col2', merged: null, revision: null }));
  await f.withholdUpdate('board_pr_moves');
  assert.equal(await f.result(await f.deliver(connection, prPayload({ title: await f.key('card') }))), 'processed');
  assert.equal((await f.pulls('card')).length, 1);
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id, 'col');
});

test('moveForPull waits for account suspension and skips moving after the manager is suspended', async t => {
  const f = await githubFixture(t);
  const connection = await f.connect([], 'owner');
  const manager = f.actors.manager!.user;
  const payload = prPayload({ title: await f.key('card') });
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  await f.read(await f.request('PUT', '/boards/brd/pr-moves', 'manager', { opened: 'col2', merged: null, revision: null }));
  const operator = await f.pool.connect();
  try {
    let signalLocked!: () => void;
    let releaseLock!: () => void;
    const locked = new Promise<void>(resolve => { signalLocked = resolve; });
    const resume = new Promise<void>(resolve => { releaseLock = resolve; });
    const removal = removeAccount({
      async query(sql: string, args: unknown[]) {
        const result = await operator.query(sql, args);
        if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
          signalLocked();
          await resume;
        }
        return result;
      },
    }, manager.email, { suspend: true });
    await Promise.race([locked, removal.then(() => assert.fail('missing user lock'))]);
    const delivery = f.deliver(connection, payload);
    try {
      let waiting = false;
      for (let i = 0; i < 80; i++) {
        await operator.query('SELECT pg_stat_clear_snapshot()');
        const blocked = await operator.query(`SELECT 1 FROM pg_stat_activity
          WHERE application_name=$1 AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
            AND query LIKE '%FROM users%FOR SHARE%'`, [f.schema]);
        if (blocked.rowCount) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.ok(waiting, 'moveForPull waited on the manager user lock');
    } finally {
      releaseLock();
      await removal;
    }
    assert.equal(await f.result(await delivery), 'processed');
  } finally {
    operator.release();
  }
  assert.equal((await f.pulls('card')).length, 1);
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id, 'col');
  assert.equal(await f.result(await f.deliver(connection, payload)), 'duplicate');
});

test('moveForPull applies an opened move after a benign edit advances github_updated_at', async t => {
  const f = await githubFixture(t);
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  const rule = await f.read(await f.request('PUT', '/boards/brd/pr-moves', 'manager', { opened: 'col2', merged: null, revision: null }));
  const eventAtT1 = readPullRequestEvent(prPayload({ title: await f.key('card'), number: 42, at: '2026-12-26T10:00:00Z' }));
  assert.ok(eventAtT1 && eventAtT1 !== 'ignored');
  const pullId = 'ghp_' + crypto.randomUUID();
  await f.pool.query(
    `INSERT INTO github_pull_requests(id,workspace_id,project_id,repository_id,repository,number,url,title,state,author_login,github_updated_at)
     VALUES($1,'ws','prj',501,'acme/website',42,'https://github.com/acme/website/pull/42',$2,'open','octocat','2026-12-26T10:00:05Z')`,
    [pullId, eventAtT1.title],
  );
  await f.pool.query(
    `INSERT INTO card_pull_requests(card_id,pull_request_id,project_id,workspace_id) VALUES('card',$1,'prj','ws')`,
    [pullId],
  );
  await inTransaction(f.pool, client => moveForPull(client, 'card', 'brd', 'prj', 'opened', eventAtT1, pullId, rule.revision));
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id, 'col2');
  // A closed PR at the newer timestamp must still refuse the stale opened move.
  await f.pool.query("UPDATE cards SET column_id='col' WHERE id='card'");
  const closedPullId = 'ghp_' + crypto.randomUUID();
  await f.pool.query(
    `INSERT INTO github_pull_requests(id,workspace_id,project_id,repository_id,repository,number,url,title,state,author_login,github_updated_at)
     VALUES($1,'ws','prj',501,'acme/website',43,'https://github.com/acme/website/pull/43',$2,'closed','octocat','2026-12-26T10:00:05Z')`,
    [closedPullId, eventAtT1.title],
  );
  await f.pool.query(
    `INSERT INTO card_pull_requests(card_id,pull_request_id,project_id,workspace_id) VALUES('card',$1,'prj','ws')`,
    [closedPullId],
  );
  await inTransaction(f.pool, client => moveForPull(client, 'card', 'brd', 'prj', 'opened', eventAtT1, closedPullId, rule.revision));
  assert.equal((await f.pool.query("SELECT column_id FROM cards WHERE id='card'")).rows[0].column_id, 'col');
});
