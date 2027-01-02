import assert from 'node:assert/strict';
import test from 'node:test';
import {OPENAPI_ROUTES} from '@flowboard/contracts/openapi';
import {createDevUserAndSession} from '../src/adapters/session.ts';
import {routeAuthFixture} from './support/route-auth-fixture.ts';

// Every signed-in route, called with real ids by people who should not get through. The whole database and
// the image store are compared before and after each call. A new route is included automatically.
type Who='foreign'|'removed'|'grantless'|'viewer'|'member';
const uri=process.env['FLOWBOARD_IDENTITY_EXTRA_TEST_DATABASE_URL'] ?? process.env['DATABASE_URL'];

// A person's own things: everyone may change these, and only for themselves.
const OWN=new Set(['PUT /session/summary','PATCH /session/profile','PATCH /session/name','PUT /me/guides/{guideId}','POST /projects',
  'POST /notifications/mark-all-read','DELETE /me/pinned-boards/{boardId}','DELETE /mcp/connections/{connectionId}']);
// What an ordinary member may change, and the part of it a viewer may also do.
const VIEWER=new Set(['POST /projects/{projectId}/leave','PUT /me/pinned-boards/{boardId}','PUT /session/last-location',
  // A token carries only what its owner can already do.
  'POST /tokens']);
const MEMBER=new Set([...VIEWER,'POST /boards/{boardId}/cards','PATCH /cards/{cardId}','POST /cards/{cardId}/move','POST /cards/{cardId}/approval','POST /cards/{cardId}/move-undo',
  'POST /cards/{cardId}/comments','POST /cards/{cardId}/image-uploads']);
// Reads that answer everyone, with their own things only. Every other read must refuse.
const OWN_READS=new Set(['GET /changes','GET /session','GET /session/summary','GET /me/guides','GET /me/pinned-boards','GET /workspaces','GET /projects',
  'GET /notifications','GET /import/template','GET /tokens','GET /mcp/connections']);
// A member without any board still sees the project itself.
const PROJECT_READS=new Set([...OWN_READS,'GET /workspaces/{workspaceId}/projects','GET /projects/{projectId}','GET /projects/{projectId}/overview',
  'GET /projects/{projectId}/access-summary','GET /projects/{projectId}/boards',
  // These answer with an empty list when no board is open to the person.
  'GET /me/tasks','GET /workspaces/{workspaceId}/my-tasks','GET /projects/{projectId}/cards/search']);
// The fixture's ids on the closed board, as JSON values.
const IDS=/"(?:brd|col|col2|card|trash|comment|image|upload|imp|inv|notif)"/;
const HIDDEN=/PRIVATE_MATRIX_(?:BOARD|CARD|TRASH|COMMENT|NOTICE|IMAGE)|Private description|Private notification/;

test('people without access cannot read or change anything through any route',{skip:!uri&&'Set a disposable local PostgreSQL URL',timeout:300_000},async t=>{
  const f=await routeAuthFixture(t);
  for(const who of ['removed','viewer','member'])f.actors[who]=await createDevUserAndSession(`matrix.${who}@flowboard.example`,`Matrix ${who}`,f.pool);
  const people:Array<[Who,string,string]>=[['removed','manager','removed'],['grantless','member','active'],['viewer','viewer','active'],['member','member','active']];
  // Leaving the project and losing access are among the calls, so access is put back before each one.
  const restore=async()=>{
    for(const [who,role,status] of people){
      await f.pool.query(`INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at)VALUES($1,'prj','ws',$2,$3,$4,NOW(),NOW())
        ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role,status=excluded.status`,['pm_'+who,f.actors[who]!.user.id,role,status]);
      if(who==='viewer'||who==='member')await f.pool.query(`INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by)VALUES('brd','prj','ws',$1,$2) ON CONFLICT DO NOTHING`,[f.actors[who]!.user.id,f.actors.owner!.user.id]);
    }
  };
  let cells=0;const allowed={viewer:new Set<string>(),member:new Set<string>()};
  for(const op of OPENAPI_ROUTES){
    const name=`${op.method} ${op.path}`;
    // Signing out and linking Google touch only the caller's own session.
    if(!['session','session-or-token','admin-secret'].includes(op.auth)||op.path==='/mcp'||op.path==='/live'||name.startsWith('POST /session/logout')||name==='POST /auth/google/link')continue;
    for(const who of ['foreign','removed','grantless','viewer','member'] as const)await t.test(`${name} / ${who}`,async()=>{
      await restore();
      const call=await f.requestFixture(op),before=await f.fingerprint();
      const response=await f.app.request(call.url,{...call.init,headers:{...(call.init.headers as Record<string,string>),Cookie:'flowboard_session='+f.actors[who]!.session.id}});
      const text=await response.text(),after=await f.fingerprint();
      // Counting a refused attempt is the one change a refusal may make.
      const changed=Object.keys(before).filter(table=>before[table]!==after[table]&&table!=='rate_limit_windows');
      cells++;
      const outside=who==='foreign'||who==='removed'||who==='grantless';
      if(response.status>=400||outside)assert.doesNotMatch(text,HIDDEN,`${name} showed ${who} something private`);
      if(who==='foreign'||who==='removed')assert.doesNotMatch(text,/PRIVATE_MATRIX/,`${name} showed ${who} the project`);
      if(outside&&op.method==='GET'&&response.status<400){
        assert.ok((who==='grantless'?PROJECT_READS:OWN_READS).has(name),`${who} could read ${name}`);
        assert.doesNotMatch(text,IDS,`${name} gave ${who} an id from a closed board`);
      }
      if(response.status>=400||op.method==='GET')assert.deepEqual(changed,[],`${name} changed data for ${who} (${response.status})`);
      if(op.method==='GET'||OWN.has(name))return;
      if(response.status<400){
        if(who==='viewer'||who==='member')allowed[who].add(name);
        const mayChange=who==='member'?MEMBER:who==='viewer'?VIEWER:who==='grantless'?new Set(['POST /projects/{projectId}/leave','POST /tokens']):new Set<string>();
        assert.ok(mayChange.has(name),`${who} was allowed to ${name}`);
      }
    });
  }
  // Proof that the callers really were signed in with working access: a matrix of 401s would pass for nothing.
  for(const name of ['POST /projects/{projectId}/leave','PUT /me/pinned-boards/{boardId}'])assert.ok(allowed.viewer.has(name),`viewer should be able to ${name}`);
  for(const name of ['PATCH /cards/{cardId}','POST /cards/{cardId}/comments'])assert.ok(allowed.member.has(name),`member should be able to ${name}`);
  t.diagnostic(JSON.stringify({cells,viewer:[...allowed.viewer],member:[...allowed.member]}));
});
