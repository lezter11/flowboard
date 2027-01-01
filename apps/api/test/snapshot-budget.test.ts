import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { SNAPSHOT_HEADER } from '@flowboard/contracts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { dueJobs } from '../src/services/job-due.ts';
import { jobHealth, recordJobRuns } from '../src/services/job-health.ts';
import { getOwnedWorkspaces, getAccessibleProjects, getProjectPeople } from '../src/adapters/rbac.ts';
import { readSessionState } from '../src/adapters/session.ts';
import { listProjectBoards } from '../src/adapters/boards.ts';
import { listPinnedBoards } from '../src/adapters/pinned-boards.ts';

test('browser budgets, snapshot revisions and removal on an independent connection', async t => {
  const f = await lifecycleFixture(t);
  const writer = new pg.Client(f.pool.options);
  await writer.connect();
  try {
  const sql:string[] = [];
  const original = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype,'query',function(this:pg.Client,...values:unknown[]) {
    sql.push(String(values[0]));
    return Reflect.apply(original,this,values);
  });
  async function read(path:string,role='member',ceiling=1,status=200) {
    sql.length=0;
    const response = await f.request('GET',path,role);
    const payload = await response.json() as any;
    assert.equal(response.status,status,path+' '+JSON.stringify(payload.error));
    assert.ok(sql.length>0 && sql.length<=ceiling, `${path} used ${sql.length} statements (max ${ceiling})`);
    return {payload, token:response.headers.get(SNAPSHOT_HEADER)};
  }

  await f.post();
  await read('/cards/card','member',4); // warm optional-column readiness
  const scopes = ['/session','/boards/brd','/notifications','/me/pinned-boards','/projects/prj/boards'];
  const revisions = [];
  for (const path of scopes) revisions.push((await read(path)).token);
  const check='/changes?boards=brd&projects=prj';
  const first=(await read(check)).payload.data;
  assert.deepEqual(revisions,[first.session,first.boards.brd,first.notifications,first.pins,first.projectBoards.prj]);
  assert.equal((await read('/projects/prj/overview')).token,null);
  assert.equal((await read('/notifications?unreadOnly=true')).token,null);
  await read('/me/guides','member',2);
  await read('/projects/prj/people?purpose=assignee&boardId=brd','member',2);
  for (const path of ['/cards/card','/cards/card/comments','/cards/card/activity']) await read(path,'member',3);
  sql.length=0;
  const location = await f.request('PUT','/session/last-location','member',{projectId:'prj',boardId:'brd'});
  assert.equal(location.status,200);
  assert.equal(sql.length,2);

  for (const role of ['owner','manager','member','viewer','outsider']) {
    const id=f.actors[role]!.user.id;
    const session=(await read('/session',role)).payload.data;
    assert.deepEqual(session.ownedWorkspaces,await getOwnedWorkspaces(id,f.pool));
    assert.deepEqual(session.accessibleProjects,await getAccessibleProjects(id,f.pool));
    assert.deepEqual(session.lastLocation,(await readSessionState(id,f.pool)).lastLocation);
    assert.deepEqual((await read('/me/pinned-boards',role)).payload.data,await listPinnedBoards(f.pool,id));
    if (role==='outsider') {
      await read('/boards/brd',role,1,404);
      await read('/projects/prj/boards',role,1,404);
      continue;
    }
    const people=await getProjectPeople(f.pool,'prj','assignee',undefined,undefined,50,'brd',id);
    assert.deepEqual((await read('/projects/prj/people?purpose=assignee&boardId=brd',role,2)).payload,people);
    assert.deepEqual((await read('/projects/prj/boards',role)).payload,await listProjectBoards(f.pool,'prj',id));
    await read('/boards/brd?due=today&cardLimitPerColumn=1',role);
  }

  const before=await read('/boards/brd');
  await writer.query("UPDATE cards SET title='Committed after read',version=version+1 WHERE id='card'");
  assert.notEqual((await read(check)).payload.data.boards.brd,before.token);
  await writer.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1",[f.actors.member!.user.id]);
  await read('/boards/brd','member',1,404);
  await read('/cards/card','member',3,404);
  await read('/cards/card/comments','member',3,404);
  await read('/cards/card/activity','member',3,404);
  assert.equal((await read('/session')).payload.data.lastLocation,null);
  } finally { await writer.end(); }
});

test('idle tick records every heartbeat in the due statement', async t => {
  const f = await lifecycleFixture(t);
  const query = f.pool.query.bind(f.pool);
  let count = 0;
  t.mock.method(f.pool,'query',(...args:unknown[]) => {
    count++;
    return Reflect.apply(query,f.pool,args);
  });
  assert.deepEqual(await dueJobs(f.pool,false),new Set());
  assert.equal(count,1);
  assert.equal((await f.pool.query('SELECT FROM job_runs WHERE succeeded_at IS NOT NULL')).rowCount,13);
});

test('each background job is due exactly when it has work, and none is forgotten', async t => {
  const f = await lifecycleFixture(t);
  const id = f.actors.member!.user.id;
  const place = "'ws','prj'";
  // One row of real work per job, removed or settled again by the second statement.
  const work: Record<string, [string, string]> = {
    'trash-purge': ["UPDATE cards SET state='trashed',deleted_at=now()-interval '2 days',deleted_by=$1,restore_until=now()-interval '1 day'",
      "UPDATE cards SET state='active',deleted_at=NULL,deleted_by=NULL,restore_until=NULL WHERE $1<>''"],
    'import-retention': [`INSERT INTO card_imports(id,workspace_id,project_id,board_id,default_column_id,uploader_id,state,expires_at,created_at,updated_at)
      VALUES('imp',${place},'brd','col2',$1,'ready',now()-interval '1 hour',now(),now())`, 'DELETE FROM card_imports WHERE uploader_id=$1'],
    'orphan-uploads': [`INSERT INTO card_image_uploads(id,workspace_id,project_id,card_id,uploader_id,filename,byte_length,content_type,sha256,state,expires_at,created_at,updated_at)
      VALUES('upl',${place},'card',$1,'a.png',1,'image/png',repeat('a',64),'awaiting_content',now()-interval '1 hour',now(),now())`, 'DELETE FROM card_image_uploads WHERE uploader_id=$1'],
    'pending-storage': ["INSERT INTO pending_storage_deletions(storage_key) SELECT 'key' WHERE $1<>''", "DELETE FROM pending_storage_deletions WHERE $1<>''"],
    outbox: [`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,next_retry_at,created_at)
      SELECT 'out',${place},'comment.created','{}','pending',now(),now() WHERE $1<>''`, "DELETE FROM outbox WHERE $1<>''"],
    'repeating-cards': [`UPDATE cards SET due_date=current_date-3,repeat_rule=jsonb_build_object('every','day','zone','UTC','actor',$1::text)`,
      "UPDATE cards SET due_date=NULL,repeat_rule=NULL WHERE $1<>''"],
    'outbox-retention': [`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,next_retry_at,created_at)
      SELECT 'old',${place},'comment.created','{}','delivered',now(),now()-interval '40 days' WHERE $1<>''`, "DELETE FROM outbox WHERE $1<>''"],
    'hosted-oauth-retention': ["INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uri,expires_at) SELECT 'c','c','https://example.invalid',now()-interval '1 day' WHERE $1<>''",
      "DELETE FROM mcp_oauth_clients WHERE $1<>''"],
    'github-retention': [`INSERT INTO github_pull_requests(id,workspace_id,project_id,repository_id,repository,number,url,title,state,github_updated_at,updated_at)
      SELECT 'pr',${place},1,'a/b',1,'https://github.com/a/b/pull/1','t','merged',now()-interval '400 days',now()-interval '400 days' WHERE $1<>''`, "DELETE FROM github_pull_requests WHERE $1<>''"],
    'expired-records': ["INSERT INTO sessions(id,user_id,expires_at) VALUES('old',$1,now()-interval '2 days')", "DELETE FROM sessions WHERE id='old' AND $1<>''"],
    'rate-windows': ["INSERT INTO rate_limit_windows(bucket,client_key,window_start,request_count) SELECT 'b','k',0,1 WHERE $1<>''", "DELETE FROM rate_limit_windows WHERE $1<>''"],
    'daily-summary': ["INSERT INTO summary_budget(day) SELECT current_date-40 WHERE $1<>''", "DELETE FROM summary_budget WHERE $1<>''"],
  };
  for (const [job, [add, settle]] of Object.entries(work)) {
    await f.pool.query(add, [id]);
    const due = await dueJobs(f.pool, true);
    assert.ok(due?.has(job), `${job} has work and must run`);
    await f.pool.query(settle, [id]);
    assert.deepEqual(await dueJobs(f.pool, true), new Set(), `${job} is settled`);
  }
  // Reminders wait for the morning in the workspace's own zone, so pick a zone where it is noon now.
  const zone = `Etc/GMT${(d => d === 0 ? '' : d > 0 ? `+${d}` : String(d))(new Date().getUTCHours() - 12)}`;
  await f.pool.query("UPDATE workspaces SET timezone=$1", [zone]);
  await f.pool.query("UPDATE cards SET due_date=(now() AT TIME ZONE $1)::date", [zone]);
  await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',now())", [id]);
  assert.ok((await dueJobs(f.pool, true))?.has('due-reminders'));
  // Cards nobody may be reminded about or repeat must not wake the job every run.
  await f.pool.query("UPDATE cards SET repeat_rule=jsonb_build_object('every','day','zone','UTC','actor',$1::text)", [id]);
  for (const [stop, restore] of [
    ["UPDATE boards SET archived=TRUE", "UPDATE boards SET archived=FALSE"],
    ["UPDATE projects SET archived=TRUE", "UPDATE projects SET archived=FALSE"],
    [`UPDATE project_memberships SET status='removed' WHERE user_id='${id}'`, `UPDATE project_memberships SET status='active' WHERE user_id='${id}'`],
  ] as const) {
    assert.ok((await dueJobs(f.pool, true))?.has('repeating-cards'));
    await f.pool.query(stop);
    assert.deepEqual(await dueJobs(f.pool, true), new Set(), stop);
    await f.pool.query(restore);
    await f.pool.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('brd','prj','ws',$1,$2) ON CONFLICT DO NOTHING", [id, f.actors.owner!.user.id]);
  }
  await f.pool.query("UPDATE cards SET repeat_rule=NULL");
  await f.pool.query("UPDATE cards SET due_date=NULL");
  // Mail work must not keep a site without mail settings busy.
  await f.pool.query("INSERT INTO summary_budget(day) VALUES(current_date-40)");
  assert.equal((await dueJobs(f.pool, false))?.has('daily-summary'), false);
  // Every scheduled job is known to the check. An unknown one would never run.
  const worker = await readFile(new URL('../src/runtime/worker.ts', import.meta.url), 'utf8');
  const scheduled = [...worker.matchAll(/\{ name: '([a-z-]+)', run:/g)].map(match => match[1]!);
  assert.deepEqual(scheduled.sort(), [...Object.keys(work), 'due-reminders'].sort());
  // When the check itself cannot run, null means "run everything", as before.
  t.mock.method(f.pool, 'query', async () => { throw new Error('no such table'); });
  assert.equal(await dueJobs(f.pool, true), null);
});

test('a job started by another job is never noted as idle, so its failures turn the health check late', async t => {
  const f = await lifecycleFixture(t);
  const succeeded = async (name: string) => (await f.pool.query('SELECT succeeded_at FROM job_runs WHERE name=$1', [name])).rows[0]?.succeeded_at?.getTime();
  for (const [cause, follower, work] of [
    ['repeating-cards', 'due-reminders', `UPDATE cards SET due_date=current_date-3,repeat_rule=jsonb_build_object('every','day','zone','UTC','actor','${f.actors.owner!.user.id}')`],
    ['trash-purge', 'pending-storage', `UPDATE cards SET due_date=NULL,repeat_rule=NULL,state='trashed',deleted_at=now()-interval '2 days',restore_until=now()-interval '1 day'`],
  ] as const) {
    await dueJobs(f.pool, true);
    await f.pool.query(work);
    await f.pool.query("UPDATE job_runs SET succeeded_at=now()-interval '61 minutes' WHERE name=$1", [follower]);
    const before = await succeeded(follower);
    for (let run = 0; run < 3; run++) {
      const due = await dueJobs(f.pool, true);
      assert.deepEqual(due, new Set([cause, follower]));
      await recordJobRuns(f.pool, [{ name: cause, ok: true }, { name: follower, ok: false }], true);
      assert.equal(await succeeded(follower), before, `${follower} has not succeeded`);
      assert.equal(await jobHealth(f.pool), 'late');
    }
  }
});

test('an invalid page size is refused before the card is looked at', async t => {
  const f = await lifecycleFixture(t);
  for (const path of ['/cards/card/activity?limit=0', '/cards/missing/activity?limit=0']) {
    const response = await f.request('GET', path, 'outsider');
    assert.equal(response.status, 422);
  }
  assert.equal((await f.request('GET', '/cards/missing/activity', 'member')).status, 404);
});

test('one broken repeat rule runs every job and says why', async t => {
  const f = await lifecycleFixture(t);
  const logs: string[] = [];
  t.mock.method(console, 'error', (line: string) => { logs.push(line); });
  await f.pool.query(`UPDATE cards SET due_date=current_date,repeat_rule=jsonb_build_object('every','day','zone','Nowhere/Land','actor',$1::text)`, [f.actors.owner!.user.id]);
  assert.equal(await dueJobs(f.pool, true), null);
  assert.deepEqual(logs.map(line => [JSON.parse(line).event, JSON.parse(line).code]), [['job_check_failed', '22023']]);
});

test('signing out, losing the board or losing the card between the two card reads gives 401, 404 and 404', async t => {
  const f = await lifecycleFixture(t);
  await f.post();
  const member = f.actors.member!;
  const query = f.pool.query.bind(f.pool);
  let between: [string, unknown[]] | undefined;
  t.mock.method(f.pool, 'query', async (...args: unknown[]) => {
    // The second statement is the one bound to the board found by the first.
    if (between && String(args[0]).includes('target.revision=$5')) {
      const [sql, values] = between;
      between = undefined;
      await query(sql, values);
    }
    return Reflect.apply(query, f.pool, args);
  });
  for (const path of ['/cards/card', '/cards/card/comments', '/cards/card/activity']) {
    for (const [change, undo, status] of [
      ["UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", "UPDATE sessions SET expires_at=now()+interval '1 day' WHERE user_id=$1", 401],
      ["DELETE FROM board_grants WHERE user_id=$1", `INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('brd','prj','ws',$1,$1)`, 404],
      ["UPDATE cards SET state='trashed',deleted_at=now(),deleted_by=$1,restore_until=now()+interval '1 day'", "UPDATE cards SET state='active',deleted_at=NULL,deleted_by=NULL,restore_until=NULL WHERE $1<>''", 404],
    ] as const) {
      between = [change, [member.user.id]];
      const response = await f.request('GET', path, 'member');
      assert.equal(between, undefined, `${path} reached its second statement`);
      assert.equal(response.status, status, `${path} after ${change}`);
      await query(undo, [member.user.id]);
      assert.equal((await f.request('GET', path, 'member')).status, 200);
    }
  }
});

test('page dates come from the database snapshot, and a broken time zone stays a calendar error', async t => {
  const f = await lifecycleFixture(t);
  const today = (await f.pool.query("SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD') AS day")).rows[0].day;
  // The app's clock is days away. Mixing the two clocks would label one day's counts with another date.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 86_400_000 });
  for (const path of ['/boards/brd', '/projects/prj/overview']) {
    const response = await f.request('GET', path, 'member');
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { data: { asOfDate: string } }).data.asOfDate, today, path);
  }
  t.mock.timers.reset();
  await f.pool.query("UPDATE workspaces SET timezone='Invalid/Zone'");
  for (const path of ['/boards/brd', '/projects/prj/overview']) {
    const response = await f.request('GET', path, 'member');
    assert.equal(response.status, 503, path);
    assert.equal((await response.json() as { error: { code: string } }).error.code, 'CONFIG_ERROR');
  }
});

test('an inbox cursor from the previous version still works', async t => {
  const f = await lifecycleFixture(t);
  const id = f.actors.member!.user.id;
  await f.pool.query(`INSERT INTO notifications(id,workspace_id,project_id,user_id,type,title,body,link,created_at,card_id)
    SELECT 'n'||n,'ws','prj',$1,'mention','t','b','/',now()-n*interval '1 minute','card' FROM generate_series(1,3) n`, [id]);
  // The previous version hashed the rows as the database driver returns them.
  const scope = (await f.pool.query(`SELECT b.project_id,b.id AS board_id,b.access_revision FROM boards b
    JOIN board_grants g ON g.board_id=b.id WHERE g.user_id=$1 ORDER BY b.project_id,b.id`, [id])).rows;
  const old = createHash('sha256').update(JSON.stringify({ actorId: id, scope })).digest('hex');
  const first = await (await f.request('GET', '/notifications?limit=1', 'member')).json() as { data: { id: string }[]; nextCursor: string };
  const cursor = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString());
  assert.equal(cursor.scopeDigest, old);
  const next = await f.request('GET', `/notifications?limit=1&cursor=${first.nextCursor}`, 'member');
  assert.equal(next.status, 200);
  assert.deepEqual((await next.json() as { data: { id: string }[] }).data.map(item => item.id), ['n2']);
});
