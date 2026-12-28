import { MemoryStorageDriver, runWithStorageDriver } from '../src/adapters/storage.ts';
import { purgeExpiredTrash } from '../src/services/trash-purge.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { runMigrations } from '../src/adapters/migrations.ts';

test('form access, private history, rotation and concurrent limits', async t => {
  const f = await lifecycleFixture(t,41);
  const call = (actor:string, body:object) => f.request('POST','/request-forms',actor,body);
  const settings = {boardId:'brd',action:'settings'};
  assert.equal((await call('owner',settings)).status,404);
  await runMigrations(f.pool);
  assert.deepEqual(await (await call('owner',settings)).json(),{data:{token:null}});
  const hidden = await call('outsider',settings);
  const absent = await call('outsider',{...settings,boardId:'missing'});
  assert.equal(hidden.status,404);
  assert.deepEqual((await hidden.json()).error.message,(await absent.json()).error.message);
  const wrongType = await f.app.request('http://localhost/api/v1/request-forms',{
    method:'POST',
    headers:{cookie:`flowboard_session=${f.actors.owner!.session.id}`, origin:'http://localhost','content-type':'text/plain'},
    body:JSON.stringify(settings),
  });
  assert.equal(wrongType.status,400);
  const enable = {...settings,action:'replace'};
  assert.equal((await call('member',enable)).status,403);
  const {data:{token}} = await (await call('manager',enable)).json();
  const submit = {action:'submit',token,input:{title:'<b>Help</b>',description:'Details',dueDate:'2028-02-29'}};
  assert.equal((await call('outsider',{...submit,input:{title:'x',columnId:'col2'}})).status,422);
  assert.equal((await call('outsider',{...submit,input:{title:'x',description:'x'.repeat(4001)}})).status,422);
  const receipt = await call('outsider',submit);
  assert.deepEqual(await receipt.json(),{data:{requests:[{title:'<b>Help</b>',category:'todo'}]}});
  const history = {action:'history',token};
  assert.deepEqual(await (await call('member',history)).json(),{data:{requests:[]}});
  await f.pool.query("UPDATE cards SET title='Private',column_id='col2' WHERE column_id='col'");
  await f.pool.query("UPDATE columns SET category='done' WHERE id='col2'");
  assert.deepEqual(await (await call('outsider',history)).json(),{data:{requests:[{title:'<b>Help</b>',category:'done'}]}});
  const burst = await Promise.all(Array.from({length:6},()=>call('outsider',submit)));
  assert.deepEqual(burst.map(r=>r.status).sort(),[200,200,200,200,429,429]);
  await f.pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at)
    SELECT 'burst_'||i,'ws','prj','brd','col','Request','none',100000+i,'active',now(),now() FROM generate_series(1,55) i`);
  await f.pool.query(`INSERT INTO board_requests(card_id,board_id,requester,original_title)
    SELECT id,'brd',$1,title FROM cards WHERE id LIKE 'burst_%'`,[f.actors.owner!.user.id]);
  assert.equal((await call('viewer',submit)).status,429);
  const next = await (await call('owner',enable)).json();
  assert.equal((await call('outsider',submit)).status,404);
  for (const table of ['boards', 'projects']) {
    await f.pool.query(`UPDATE ${table} SET archived=true`);
    const current = await (await call('manager',settings)).json();
    assert.ok(current.data.token);
    assert.equal((await call('manager',enable)).status,409);
    assert.equal((await call('manager',{...settings,action:'disable'})).status,200);
    await f.pool.query(`UPDATE ${table} SET archived=false`);
    assert.equal((await call('outsider',{...history,token:current.data.token})).status,404);
    assert.equal((await call('owner',enable)).status,200);
  }
  assert.equal((await call('outsider',{...history,token:next.data.token})).status,404);
});

test('runtime role can enable and submit a request', async t => {
  const f = await lifecycleFixture(t, false, 'create-cards');
  const settings = await f.request('POST','/request-forms','owner',{action:'replace', boardId:'brd'});
  assert.equal(settings.status, 200);
  const {data:{token}} = await settings.json();
  const result = await f.request('POST','/request-forms','outsider',{action:'submit', token, input:{title:'A request', description:'Details'}});
  assert.equal(result.status, 200);
});

test('trash purge removes the original request and pending approval', async t => {
  const f = await lifecycleFixture(t);
  const member = f.actors.member!.user.id;
  await f.pool.query("INSERT INTO request_forms(board_id) VALUES ('brd')");
  await f.pool.query("INSERT INTO board_requests(card_id,board_id,requester,original_title) VALUES ('card','brd',$1,'private')",[member]);
  await f.pool.query("UPDATE cards SET approval=$1 WHERE id='card'", [{status:'pending',approverId:member,requesterId:f.actors.owner!.user.id}]);
  const response = await f.request('POST','/cards/card/delete','owner',{expectedVersion:1,expectedBoardVersion:await f.version()});
  assert.equal(response.status,200);
  await runWithStorageDriver(new MemoryStorageDriver(), () => purgeExpiredTrash(f.pool, {asOfDate: new Date(Date.now() + 48 * 3_600_000)}));
  assert.equal((await f.pool.query('SELECT * FROM board_requests')).rowCount,0);
  assert.equal((await f.pool.query("SELECT approval FROM cards WHERE id='card' AND state='purged'")).rows[0].approval,null);
});

test('form configuration and history require only table DML', async t => {
  const f = await lifecycleFixture(t, false, true);
  const settings = await f.request('POST','/request-forms','owner',{action:'replace',boardId:'brd'});
  assert.equal(settings.status,200);
  const {data:{token}} = await settings.json();
  const history = await f.request('POST','/request-forms','outsider',{action:'history',token});
  assert.deepEqual(await history.json(),{data:{requests:[]}});
  await f.withholdUpdate('board_requests');
  const unavailable = await f.request('POST','/request-forms','owner',{action:'settings',boardId:'brd'});
  assert.equal(unavailable.status,404);
});

test('trash purge fails closed when board_requests lacks DELETE or SELECT', async t => {
  for (const privilege of ['DELETE', 'SELECT'] as const) {
    const f = await lifecycleFixture(t, false, true);
    const member = f.actors.member!.user.id;
    await f.pool.query("INSERT INTO request_forms(board_id) VALUES ('brd')");
    await f.pool.query("INSERT INTO board_requests(card_id,board_id,requester,original_title) VALUES ('card','brd',$1,'private')", [member]);
    const trashed = await f.request('POST', '/cards/card/delete', 'owner', { expectedVersion: 1, expectedBoardVersion: await f.version() });
    assert.equal(trashed.status, 200);
    await f.withhold('board_requests', privilege);
    await assert.rejects(
      () => runWithStorageDriver(new MemoryStorageDriver(), () => purgeExpiredTrash(f.pool, { asOfDate: new Date(Date.now() + 48 * 3_600_000) })),
      /Missing request receipt cleanup privileges/,
    );
    const card = (await f.pool.query("SELECT state, title FROM cards WHERE id='card'")).rows[0];
    assert.equal(card.state, 'trashed');
    assert.notEqual(card.title, '[Purged card]');
    if (privilege === 'DELETE') {
      assert.equal((await f.pool.query('SELECT * FROM board_requests')).rowCount, 1);
    }
  }
});

test('request forms reject NUL boardId, avoid junk rows on disable, and refuse CSRF and PATs', async t => {
  const f = await lifecycleFixture(t);
  assert.equal((await f.request('POST', '/request-forms', 'owner', { action: 'settings', boardId: 'brd\u0000' })).status, 422);
  const disabled = await f.request('POST', '/request-forms', 'owner', { action: 'disable', boardId: 'brd' });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), { data: { token: null } });
  assert.equal((await f.pool.query('SELECT * FROM request_forms')).rowCount, 0);
  const csrf = await f.app.request('http://localhost/api/v1/request-forms', {
    method: 'POST',
    headers: {
      cookie: `flowboard_session=${f.actors.owner!.session.id}`,
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action: 'settings', boardId: 'brd' }),
  });
  assert.equal(csrf.status, 403);
  const { token } = await createPersonalAccessToken(f.pool, {
    userId: f.actors.owner!.user.id, name: 'Form PAT', projectId: 'prj', scopes: ['projects:read', 'cards:create'], expiresInDays: 1,
  });
  const pat = await f.app.request('http://localhost/api/v1/request-forms', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'settings', boardId: 'brd' }),
  });
  assert.equal(pat.status, 403);
});
