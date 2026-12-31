import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { SNAPSHOT_HEADER } from '@flowboard/contracts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { dueJobs } from '../src/services/job-due.ts';
import { getOwnedWorkspaces, getAccessibleProjects, getProjectPeople } from '../src/adapters/rbac.ts';
import { readSessionState } from '../src/adapters/session.ts';
import { listProjectBoards } from '../src/adapters/boards.ts';
import { listPinnedBoards } from '../src/adapters/pinned-boards.ts';

test('browser budgets, snapshot revisions and removal on an independent connection', async t => {
  const f = await lifecycleFixture(t);
  const writer = await f.pool.connect();
  t.after(() => writer.release());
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
  const scopes = ['/session','/boards/brd','/notifications','/me/pinned-boards','/projects/prj/boards','/projects/prj/overview'];
  const revisions = [];
  for (const path of scopes) revisions.push((await read(path)).token);
  const check='/changes?boards=brd&projects=prj';
  const first=(await read(check)).payload.data;
  assert.deepEqual(revisions.slice(0,5),[first.session,first.boards.brd,first.notifications,first.pins,first.projectBoards.prj]);
  assert.deepEqual(JSON.parse(revisions[5]!),[first.session,first.projectBoards.prj,first.boards]);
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
