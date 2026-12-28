import assert from 'node:assert/strict';
import test from 'node:test';
import { myTasksQuerySchema, myWorkQuerySchema } from '@flowboard/contracts';
import { getMyTasks } from '../src/adapters/cards.ts';
import type pg from 'pg';

test('My work requires a valid personal calendar and explicit scope, with no actor override', () => {
  const query = { scope:'work', timezone:'Asia/Kolkata' };
  assert.equal(myTasksQuerySchema.safeParse({}).success,false);
  assert.equal(myWorkQuerySchema.parse(query).limit,50);
  for (const invalid of [{scope:'work'}, {timezone:'UTC'}, {...query,timezone:'Mars/Olympus'},
    {...query,actorId:'another'}, {...query,projectId:''}, {...query,workspaceId:'ws'}, {...query,limit:101}]) {
    assert.equal(myWorkQuerySchema.safeParse(invalid).success,false);
  }
});

test('My work binds the page to the actor and applies access and open conditions before the limit', async () => {
  const calls: Array<{sql:string;params:unknown[]}> = [];
  const client = {async query(sql:string,params:unknown[]) {
    calls.push({sql,params});
    return {rows:[]};
  }} as unknown as pg.Pool;
  const page = await getMyTasks(client,'person',{scope:'work',timezone:'Pacific/Kiritimati',limit:15});
  assert.equal(page.timezone,'Pacific/Kiritimati');
  assert.equal(page.nextCursor,null);
  const reads=calls.filter(call=>call.sql.includes('JOIN card_assignees'));
  assert.equal(reads.length,1);
  const read=reads[0]!;
  assert.deepEqual(read.params,['person',null,16]);
  for(const predicate of ["col.category <> 'done'",'ca.user_id = $1','board_grants','project_memberships','p.archived','b.archived']) {
    assert.ok(read.sql.includes(predicate) && read.sql.indexOf(predicate)<read.sql.indexOf('LIMIT'));
  }
});

test('Revocation between selection and access locks stops all detail reads', async () => {
  const calls:string[]=[];
  const client = {async query(sql:string) {
    calls.push(sql);
    if(sql.includes('JOIN card_assignees')) return {rows:[{id:'assigned',board_id:'restricted'}]};
    return {rows:[]};
  }} as unknown as pg.Pool;
  await assert.rejects(getMyTasks(client,'person',{scope:'work',timezone:'UTC'}),{code:'NOT_FOUND'});
  assert.ok(calls.some(sql=>sql.includes('FOR SHARE OF pm,bg')));
  assert.ok(!calls.some(sql=>sql.includes('FROM comments')));
});

test('My work joins card_assignees on project_id and narrows single-project scans directly', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = { async query(sql: string, params: unknown[]) {
    calls.push({ sql, params });
    if (sql.includes('SELECT w.timezone,p.archived')) return { rows: [{ timezone: 'UTC', archived: false }] };
    return { rows: [] };
  } } as unknown as pg.Pool;
  await getMyTasks(client, 'person', { scope: 'work', projectId: 'prj_1', timezone: 'UTC', limit: 15 });
  const read = calls.find(call => call.sql.includes('JOIN card_assignees'));
  assert.ok(read);
  assert.ok(read.sql.includes('ca.card_id = c.id AND ca.project_id = c.project_id'));
  assert.ok(read.sql.includes('c.project_id = $2'));
  assert.ok(read.sql.includes('ca.project_id = $2'));
  assert.equal(read.sql.includes('($2::text IS NULL OR c.project_id = $2)'), false);
  assert.deepEqual(read.params, ['person', 'prj_1', 16]);
});
