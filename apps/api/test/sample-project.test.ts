import { versionedBoardLifecycleBody, versionedProjectLifecycleBody } from './support/board-lifecycle-fixture.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { MemoryStorageDriver, runWithStorageDriver } from '../src/adapters/storage.ts';
import { createApp } from '../src/http/app.ts';
import { acquireWriteGrantLock, acquireWritableProjectContextLock } from '../src/adapters/rbac.ts';
import { processPendingStorageDeletions } from '../src/services/trash-purge.ts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { dispatchHostedMcpRequest } from '../src/http/hosted-mcp-context.ts';
import { createSession } from '../src/adapters/session.ts';
import { countOwnedActiveProjects, countOwnedTotalProjects } from '../src/adapters/quotas.ts';

test('Walkthrough owner-only sample removal', async t => {
  const { pool } = await lifecycleFixture(t);
  const storage = new MemoryStorageDriver();
  const app = createApp(async () => {}, { pool, storage });
  const suffix = crypto.randomBytes(8).toString('hex');
  const users = ['owner', 'manager', 'member', 'viewer'].map((role) => ({ role, id: `b18_${role}_${suffix}` }));
  const cookies = new Map<string, string>();

    for (const user of users) {
      await pool.query('INSERT INTO users (id,email,display_name,created_at,updated_at) VALUES ($1,$2,$3,NOW(),NOW())', [user.id, `${user.id}@example.test`, user.role]);
      const session = await createSession(user.id, 24, pool);
      cookies.set(user.role, `flowboard_session=${session.id}`);
    }
    const create = async (role: string, path: string, body: object, key: string) => app.request(path, {
      method: 'POST', headers: { cookie: cookies.get(role)!, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(await versionedProjectLifecycleBody(pool,path,await versionedBoardLifecycleBody(pool,path,body,key),key)),
    });
    const originalKey = crypto.randomUUID();
    const make = async (isSample: boolean) => {
      const response = await create('owner','/api/v1/projects',{name:'Practice',isSample},isSample ? originalKey : crypto.randomUUID());
      assert.equal(response.status,201,await response.clone().text());
      return (await response.json() as any).data;
    };
    const normal = await make(false);
    const sample = await make(true);
    assert.equal(sample.isSample,true);
    const owner = users[0]!.id;
    assert.equal(await countOwnedActiveProjects(pool,owner),1);
    const client = await pool.connect();
    try { assert.equal(await countOwnedTotalProjects(client,owner),1); } finally { client.release(); }
    assert.equal((await create('owner','/api/v1/projects',{name:'More',isSample:true},crypto.randomUUID())).status,409);
    await assert.rejects(pool.query('UPDATE projects SET is_sample=true WHERE id=$1',[normal.id]),/permanent/);
    const remove = (id:string,role='owner',name='Practice',key:string=crypto.randomUUID()) =>
      app.request(`/api/v1/projects/${id}`,{
        method:'DELETE',headers:{cookie:cookies.get(role)!, 'content-type':'application/json','idempotency-key':key},
        body:JSON.stringify({name}),
      });
    assert.equal((await remove(normal.id)).status,404);
    assert.equal((await remove(sample.id,'owner','Wrong')).status,409);
    assert.equal((await remove(sample.id,'unknown')).status,401);
    for (const user of users.slice(1)) {
      await pool.query(`INSERT INTO project_memberships (id,project_id,workspace_id,user_id,role,status,version,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,'active',1,NOW(),NOW())`, [`pm_${user.id}`, sample.id, sample.workspaceId, user.id, user.role]);
      assert.equal((await remove(sample.id,user.role)).status,404);
    }
    const board = await create('owner',`/api/v1/projects/${sample.id}/boards`,{name:'Practice board'},crypto.randomUUID());
    assert.equal(board.status,201,await board.clone().text());
    const pat = await createPersonalAccessToken(pool, {
      userId:owner,name:'Practice test',scopes:['projects:read'],projectId:sample.id,
    });
    const url = `http://localhost/api/v1/projects/${sample.id}`;
    const options = {method:'DELETE',headers:{authorization:`Bearer ${pat.token}`,'content-type':'application/json',
      'idempotency-key':crypto.randomUUID()},body:JSON.stringify({name:'Practice'})};
    assert.equal((await app.request(url,options)).status,403);
    const actor = (await app.request('/api/v1/session',{headers:{cookie:cookies.get('owner')!}}));
    const principal = {actor:(await actor.json() as any).data.user,projectId:sample.id,scopes:['projects:read'] as ['projects:read'],
      resource:'http://localhost/api/v1/mcp',connectionId:'test',accessTokenId:'test'};
    const mcp = await dispatchHostedMcpRequest(async request => app.fetch(request),new Request(url,options),principal,pool);
    assert.equal(mcp.status,403);
    const boardId = (await board.json() as any).data.id;
    const column = (await pool.query('SELECT id FROM columns WHERE board_id=$1 LIMIT 1',[boardId])).rows[0];
    await pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'Practice','none',100,'active',NOW(),NOW())`,
      ['sample_'+suffix,sample.workspaceId,sample.id,boardId,column.id]);
    await pool.query(`INSERT INTO comments(id,workspace_id,project_id,card_id,author_id,body,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'Practice',NOW(),NOW())`,['comment_'+suffix,sample.workspaceId,sample.id,'sample_'+suffix,owner]);
    const scope = [sample.workspaceId, sample.id, 'sample_'+suffix, owner];
    const imageKey = 'practice/images/'+suffix;
    const stagingKey = 'practice/staging/'+suffix;
    await storage.put(imageKey, new Uint8Array([1]), 'image/png');
    await storage.put(stagingKey, new Uint8Array([2]), 'image/png');
    await pool.query(`INSERT INTO card_images(workspace_id,project_id,card_id,uploader_id,id,filename,byte_length,content_type,storage_key,sha256,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'practice.png',1,'image/png',$6,repeat('a',64),NOW(),NOW())`,[...scope,'img_'+suffix,imageKey]);
    await pool.query(`INSERT INTO card_image_uploads(workspace_id,project_id,card_id,uploader_id,id,filename,byte_length,content_type,staging_storage_key,sha256,state,expires_at,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'pending.png',1,'image/png',$6,repeat('b',64),'content_received',NOW()+interval '1 day',NOW(),NOW())`,
      [...scope,'upload_'+suffix,stagingKey]);
    // Everything else a project can collect, including rows that only hang off another row.
    await pool.query(`INSERT INTO project_links(id,workspace_id,project_id,title,url,position,created_at,updated_at)
      VALUES ($1,$2,$3,'Spec','https://example.test/spec',0,NOW(),NOW())`,['link_'+suffix,sample.workspaceId,sample.id]);
    await pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at)
      VALUES ($1,$2,$3,'friend@example.test','viewer',repeat('c',64),$4,'pending',NOW()+interval '1 day',NOW(),NOW())`,['inv_'+suffix,sample.id,sample.workspaceId,owner]);
    await pool.query(`INSERT INTO activity_log(id,workspace_id,project_id,card_id,actor_id,action,created_at)
      VALUES ($1,$2,$3,$4,$5,'card.created',NOW())`,['act_'+suffix,sample.workspaceId,sample.id,'sample_'+suffix,owner]);
    await pool.query(`INSERT INTO card_import_duplicates(workspace_id,project_id,board_id,external_id,card_id,row_hash,created_at)
      VALUES ($1,$2,$3,'row-1',$4,'hash',NOW())`,[sample.workspaceId,sample.id,boardId,'sample_'+suffix]);
    await pool.query(`INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES ($1,$2,$3,$4,$5)`,
      [boardId,sample.id,sample.workspaceId,users[2]!.id,owner]);
    await pool.query(`INSERT INTO pinned_boards(user_id,board_id,project_id,workspace_id) VALUES ($1,$2,$3,$4),($5,$2,$3,$4)`,
      [owner,boardId,sample.id,sample.workspaceId,users[2]!.id]);
    await pool.query(`INSERT INTO github_pull_requests(id,workspace_id,project_id,repository_id,repository,number,url,title,state,github_updated_at)
      VALUES ($1,$2,$3,1,'acme/website',1,'https://github.com/acme/website/pull/1','Practice','open',NOW())`,['pr_'+suffix,sample.workspaceId,sample.id]);
    await pool.query(`INSERT INTO card_pull_requests(card_id,pull_request_id,project_id,workspace_id) VALUES ($1,$2,$3,$4)`,
      ['sample_'+suffix,'pr_'+suffix,sample.id,sample.workspaceId]);
    await pool.query(`INSERT INTO mcp_oauth_connections(id,user_id,project_id,client_id,client_name,resource,scopes)
      VALUES ($1,$2,$3,'local-test','Local','http://localhost',ARRAY['projects:read'])`,['mcp_'+suffix,owner,sample.id]);
    await pool.query(`INSERT INTO project_github_connections(id,workspace_id,project_id,secret_salt,secret_key_id,secret_set_by,created_by)
      VALUES ($1,$2,$3,repeat('a',64),repeat('b',16),$4,$4)`,['ghc_'+crypto.randomUUID(),sample.workspaceId,sample.id,owner]);
    await pool.query(`INSERT INTO github_webhook_deliveries(connection_id,delivery_id,body_sha256)
      SELECT id,$2,repeat('d',64) FROM project_github_connections WHERE project_id=$1`,[sample.id,crypto.randomUUID()]);
    await pool.query(`INSERT INTO mcp_oauth_access_tokens(id,token_hash,connection_id,resource,scopes)
      VALUES ($1,repeat('e',64),$2,'http://localhost',ARRAY['projects:read'])`,['mat_'+suffix,'mcp_'+suffix]);
    await pool.query(`INSERT INTO notifications(id,workspace_id,project_id,card_id,user_id,type,title,body,link,created_at)
      VALUES ($1,$2,$3,$4,$5,'mention','Practice','Practice','/practice',NOW())`,
      ['ntf_'+suffix,sample.workspaceId,sample.id,'sample_'+suffix,users[1]!.id]);
    await pool.query(`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at)
      VALUES ($1,$2,$3,'invitation_email','{}','pending',0,NOW(),NOW())`,['mail_'+suffix,sample.workspaceId,sample.id]);
    await pool.query(`INSERT INTO card_imports(id,workspace_id,project_id,board_id,default_column_id,uploader_id,state,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,'uploaded',NOW(),NOW())`,['import_'+suffix,sample.workspaceId,sample.id,boardId,column.id,owner]);
    const key = crypto.randomUUID();
    const edit = await pool.connect();
    await edit.query('BEGIN');
    await edit.query('UPDATE projects SET name=$2 WHERE id=$1',[sample.id,'Renamed']);
    const stale = remove(sample.id);
    await edit.query('COMMIT');
    edit.release();
    assert.equal((await stale).status,409);
    const retry = () => remove(sample.id,'owner','Renamed',key);
    for (const result of await Promise.all([retry(),retry()])) {
      assert.equal(result.status,200,await result.clone().text());
    }
    assert.equal((await retry()).status,200);
    assert.equal((await remove(normal.id,'owner','Renamed',key)).status,409);
    assert.equal((await create('owner','/api/v1/projects',{name:'Practice',isSample:true},originalKey)).status,409);
    assert.equal(await storage.get(imageKey), null);
    assert.equal(await storage.get(stagingKey), null);
    const tables = await pool.query(`SELECT table_name FROM information_schema.columns
      WHERE table_schema=current_schema() AND column_name='project_id'`);
    for (const row of tables.rows) {
      assert.match(row.table_name,/^[a-z_]+$/);
      assert.equal((await pool.query(`SELECT 1 FROM ${row.table_name} WHERE project_id=$1`,[sample.id])).rowCount,0,row.table_name);
    }
    for (const table of ['github_webhook_deliveries','card_pull_requests','mcp_oauth_access_tokens','card_import_rows','comment_mentions']) {
      assert.equal((await pool.query(`SELECT 1 FROM ${table}`)).rowCount,0,table);
    }
    const inbox = await app.request('/api/v1/notifications',{headers:{cookie:cookies.get('manager')!}});
    assert.equal(inbox.status,200);
    assert.equal((await inbox.text()).includes('Practice'),false);
    assert.deepEqual((await pool.query('SELECT id FROM projects WHERE id=ANY($1)',[[sample.id,normal.id]])).rows,[{id:normal.id}]);
});

test('Before 0036 ordinary projects still work and sample requests fail closed', async t => {
  const f = await lifecycleFixture(t, 35);
  const response = await f.request('POST','/projects','owner',{name:'Ordinary'});
  assert.equal(response.status,201,await response.clone().text());
  const project = (await response.json() as any).data;
  assert.equal(project.isSample,undefined);
  for (const path of ['/projects','/projects/'+project.id,'/session']) {
    const read = await f.request('GET',path);
    assert.equal(read.status,200,await read.clone().text());
    assert.equal((await read.text()).includes(project.id),true);
  }
  assert.equal((await f.request('POST','/projects','owner',{name:'Sample',isSample:true})).status,409);
  assert.equal((await f.request('DELETE','/projects/'+project.id,'owner',{name:'Ordinary'})).status,404);
  await runMigrations(f.pool);
  assert.equal((await f.request('DELETE','/projects/'+project.id,'owner',{name:'Ordinary'})).status,404);
});

test('Invite acceptance receipts vanish only for the removed sample', async t => {
  const f = await lifecycleFixture(t);
  const response = await f.request('POST','/projects','owner',{name:'Sample',isSample:true});
  assert.equal(response.status,201,await response.clone().text());
  const project = (await response.json() as any).data;
  const invitee = f.actors.outsider!.user;
  await f.pool.query("UPDATE users SET first_name='Test',last_name='Invitee' WHERE id=$1",[invitee.id]);
  const accept = async (id:string,workspace:string) => {
    const token = crypto.randomBytes(32).toString('hex');
    await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at)
      VALUES ($1,$2,$3,$4,'member',$5,$6,'pending',NOW()+interval '1 day',NOW(),NOW())`,
      [crypto.randomUUID(),id,workspace,invitee.email,crypto.createHash('sha256').update(token).digest('hex'),f.actors.owner!.user.id]);
    const result = await f.request('POST','/invitations/accept','outsider',{token});
    assert.equal(result.status,200,await result.clone().text());
  };
  await accept(project.id,project.workspaceId);
  await accept('prj','ws');
  const receipts = async () => (await f.pool.query(`SELECT response_body->'data'->>'projectId' AS project
    FROM idempotency_receipts WHERE actor_id=$1 AND scope_type='actor' ORDER BY project`,[invitee.id])).rows;
  assert.deepEqual(await receipts(),[{project:'prj'},{project:project.id}]);
  const removed = await f.request('DELETE','/projects/'+project.id,'owner',{name:'Sample'});
  assert.equal(removed.status,200,await removed.clone().text());
  assert.deepEqual(await receipts(),[{project:'prj'}]);
});

test('Sample deletion: request contract, kept mark, tokens, races and one per workspace', async t => {
  const f = await lifecycleFixture(t);
  const make = async () => {
    const response = await f.request('POST','/projects','owner',{name:'Sample',isSample:true});
    return { status: response.status, data: response.status === 201 ? (await response.json() as any).data : null };
  };
  // Two creations at once make exactly one sample.
  const both = await Promise.all([make(), make()]);
  assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
  const sample = both.find(r => r.data)!.data;
  await assert.rejects(f.pool.query('UPDATE projects SET is_sample=false WHERE id=$1',[sample.id]), /permanent/);
  const versionNow = async () => (await f.pool.query('SELECT version FROM projects WHERE id=$1',[sample.id])).rows[0].version as number;

  // Editing, archiving and reopening keep the sample mark in the answer.
  for (const [method, path, body] of [['PATCH','',{description:'Practice'}], ['POST','/archive',{}], ['POST','/reopen',{}]] as const) {
    const response = await f.request(method, '/projects/'+sample.id+path, 'owner', { ...body, expectedVersion: await versionNow() });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json() as any).data.isSample, true, method+path);
  }

  const noKey = await f.app.request('http://localhost/api/v1/projects/'+sample.id, {
    method: 'DELETE', headers: { cookie: `flowboard_session=${f.actors.owner!.session.id}`, origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Sample' }),
  });
  assert.equal(noKey.status, 400);
  assert.equal((await noKey.json() as any).error.code, 'IDEMPOTENCY_KEY_REQUIRED');

  const token = await createPersonalAccessToken(f.pool, { userId: f.actors.owner!.user.id, name: 'Sample only', scopes: ['projects:read'], projectId: sample.id });
  const board = await f.request('POST','/projects/'+sample.id+'/boards','owner',{name:'Practice board'});
  assert.equal(board.status, 201, await board.clone().text());
  const boardId = (await board.json() as any).data.id;
  await f.pool.query('UPDATE projects SET default_board_id=$2 WHERE id=$1',[sample.id, boardId]);
  await f.pool.query('UPDATE users SET last_project_id=$2,last_board_id=$3 WHERE id=$1',[f.actors.owner!.user.id, sample.id, boardId]);

  // An archived sample deletes too, while an edit to it and to another project run at the same moment.
  const before = await versionNow();
  const archived = await f.request('POST','/projects/'+sample.id+'/archive','owner',{expectedVersion:before});
  assert.equal(archived.status, 200, await archived.clone().text());
  const unrelated = (await f.pool.query("SELECT version FROM projects WHERE id='prj'")).rows[0].version;
  const [removed, edit, other] = await Promise.all([
    f.request('DELETE','/projects/'+sample.id,'owner',{name:'Sample'}),
    f.request('PATCH','/projects/'+sample.id,'owner',{description:'late',expectedVersion:before+1}),
    f.request('PATCH','/projects/prj','owner',{description:'Unrelated',expectedVersion:unrelated}),
  ]);
  assert.equal(removed.status, 200, await removed.clone().text());
  assert.ok(edit.status < 500, 'a late edit never fails with a server error: '+edit.status);
  assert.equal(other.status, 200, await other.clone().text());

  // The token for the deleted sample is gone; it did not become a token for everything.
  assert.equal((await f.pool.query('SELECT 1 FROM personal_access_tokens WHERE name=$1',['Sample only'])).rowCount, 0);
  const usingToken = await f.app.request('http://localhost/api/v1/projects', { headers: { authorization: 'Bearer '+token.token } });
  assert.equal(usingToken.status, 401);
  const user = (await f.pool.query('SELECT last_project_id,last_board_id FROM users WHERE id=$1',[f.actors.owner!.user.id])).rows[0];
  assert.deepEqual(user, { last_project_id: null, last_board_id: null });
  // A new sample can be made after the old one is gone.
  assert.equal((await make()).status, 201);
});

/** A sample with one board, one card, one waiting upload and a member who may write to it. */
async function sampleWithMember(t: import('node:test').TestContext, storage: MemoryStorageDriver) {
  const f = await lifecycleFixture(t);
  const app = createApp(async () => {}, { pool: f.pool, storage });
  const call = (method: string, path: string, body?: object) => app.request('http://localhost/api/v1'+path, {
    method, headers: { cookie: `flowboard_session=${f.actors.owner!.session.id}`, origin: 'http://localhost', 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const made = await call('POST','/projects',{name:'Sample',isSample:true});
  assert.equal(made.status, 201, await made.clone().text());
  const sample = (await made.json() as any).data;
  const board = await call('POST','/projects/'+sample.id+'/boards',{name:'Practice board'});
  assert.equal(board.status, 201, await board.clone().text());
  const boardId = (await board.json() as any).data.id;
  const member = f.actors.outsider!.user.id;
  await f.pool.query(`INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at) VALUES('pm_sample',$1,$2,$3,'member','active',NOW(),NOW())`,[sample.id,sample.workspaceId,member]);
  await f.pool.query(`INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES($1,$2,$3,$4,$5)`,[boardId,sample.id,sample.workspaceId,member,f.actors.owner!.user.id]);
  const column = (await f.pool.query('SELECT id FROM columns WHERE board_id=$1 LIMIT 1',[boardId])).rows[0].id;
  await f.pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at) VALUES('sample_card',$1,$2,$3,$4,'Practice','none',100,'active',NOW(),NOW())`,[sample.workspaceId,sample.id,boardId,column]);
  await f.pool.query(`INSERT INTO card_image_uploads(id,workspace_id,project_id,card_id,uploader_id,filename,byte_length,content_type,staging_storage_key,sha256,state,expires_at,created_at,updated_at)
    VALUES('sample_upload',$1,$2,'sample_card',$3,'a.png',1,'image/png','sample/staging',repeat('a',64),'content_received',NOW()+interval '1 day',NOW(),NOW())`,[sample.workspaceId,sample.id,member]);
  return { f, call, sample, boardId, member };
}

for (const projectLockToo of [false, true]) {
  test(`A member write already under way does not deadlock the delete (project lock ${projectLockToo ? 'taken' : 'not taken'})`, async t => {
    const { f, call, sample, boardId, member } = await sampleWithMember(t, new MemoryStorageDriver());
    const write = await f.pool.connect();
    try {
      // The same steps the image routes take, paused halfway.
      await write.query('BEGIN');
      await acquireWriteGrantLock(write, sample.id, member, 'member', boardId);
      if (projectLockToo) await acquireWritableProjectContextLock(write, sample.id, boardId);
      const removal = call('DELETE','/projects/'+sample.id,{name:'Sample'});
      await new Promise(resolve => setTimeout(resolve, 400));
      await write.query('SELECT 1 FROM card_image_uploads WHERE id=$1 FOR UPDATE',['sample_upload']);
      await write.query('COMMIT');
      const removed = await removal;
      assert.equal(removed.status, 200, await removed.clone().text());
    } finally {
      await write.query('ROLLBACK').catch(() => {});
      write.release();
    }
  });
}

test('Stored files are still removed after object storage was unavailable', async t => {
  const storage = new MemoryStorageDriver();
  const { f, call, sample } = await sampleWithMember(t, storage);
  await storage.put('sample/staging', new Uint8Array([1]), 'image/png');
  const remove = storage.delete.bind(storage);
  storage.delete = async () => { throw new Error('storage unavailable'); };
  const removed = await call('DELETE','/projects/'+sample.id,{name:'  Sample  '});
  assert.equal(removed.status, 200, await removed.clone().text());
  assert.equal((await f.pool.query("SELECT 1 FROM pending_storage_deletions WHERE storage_key='sample/staging'")).rowCount, 1);
  storage.delete = remove;
  await f.pool.query("UPDATE pending_storage_deletions SET next_retry_at=NOW() - interval '1 minute', lease_until=NULL, lease_token=NULL");
  await runWithStorageDriver(storage, () => processPendingStorageDeletions(f.pool));
  assert.equal(await storage.get('sample/staging'), null);
  assert.equal((await f.pool.query('SELECT 1 FROM pending_storage_deletions')).rowCount, 0);
});
