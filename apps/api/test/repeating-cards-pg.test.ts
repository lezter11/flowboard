import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { nextDue, repeatCards } from '../src/services/repeating-cards.ts';

test('overlapping jobs hand off the schedule once and omit revoked assignees', async t => {
  const f = await lifecycleFixture(t, false, 'create-cards');
  const member = f.actors.member!.user.id;
  const owner = f.actors.owner!.user.id;
  const response = await f.request('PATCH','/cards/card','owner',{
    expectedVersion:1, dueDate:'2020-01-31', repeat:'monthly', repeatZone:'Asia/Kolkata',
    description:'- [x] Send', assigneeIds:[member,owner],
  });
  assert.equal(response.status,200,await response.clone().text());
  await f.pool.query('DELETE FROM board_grants WHERE user_id=$1',[member]);
  await Promise.all([repeatCards(f.pool),repeatCards(f.pool)]);
  await repeatCards(f.pool);
  const result = await f.pool.query(`SELECT id,description,repeat_rule,
      due_date > (now() AT TIME ZONE 'Asia/Kolkata')::date AS future,
      ARRAY(SELECT user_id FROM card_assignees WHERE card_id=c.id) ids
    FROM cards c ORDER BY created_at,id`);
  assert.equal(result.rowCount,2);
  assert.equal(result.rows[0].repeat_rule,null);
  const copy = result.rows[1];
  assert.equal(copy.description,'- [ ] Send');
  assert.equal(copy.repeat_rule.day,31);
  assert.equal(copy.future,true);
  assert.deepEqual(copy.ids,[owner]);
});

test('archiving, lost author access and trash prevent copies', async t => {
  const f = await lifecycleFixture(t);
  const response = await f.request('PATCH','/cards/card','member',{
    expectedVersion:1,dueDate:'2020-01-01',repeat:'daily',repeatZone:'UTC',
  });
  assert.equal(response.status,200,await response.clone().text());
  await f.pool.query('UPDATE boards SET archived=true');
  await repeatCards(f.pool);
  await f.pool.query('UPDATE boards SET archived=false');
  await f.pool.query('DELETE FROM board_grants WHERE user_id=$1',[f.actors.member!.user.id]);
  await repeatCards(f.pool);
  assert.equal((await f.pool.query('SELECT id FROM cards')).rowCount,1);
  assert.equal((await f.request('POST','/cards/card/delete','owner',{expectedVersion:2,expectedBoardVersion:await f.version()})).ok,true);
  assert.equal((await f.pool.query("SELECT repeat_rule FROM cards WHERE id='card'")).rows[0].repeat_rule,null);
});

test('before migration 0044 the job skips and the control stays hidden', async t => {
  const f = await lifecycleFixture(t,41);
  await repeatCards(f.pool);
  const response = await f.request('GET','/cards/card');
  assert.equal(response.status,200);
  const refused = await f.request('PATCH','/cards/card','owner',{
    expectedVersion:1,dueDate:'2026-03-01',repeat:'weekly',repeatZone:'UTC',
  });
  assert.equal(refused.status,422);
  assert.equal((await f.request('PATCH','/cards/card','owner',{expectedVersion:1,title:'Still editable'})).status,200);
  assert.equal('repeat' in (await response.json() as {data:object}).data,false);
});

test('suspended actors pause schedules and suspended assignees are omitted on resumption', async t => {
  const f = await lifecycleFixture(t);
  const member = f.actors.member!.user.id;
  const owner = f.actors.owner!.user.id;
  const result = await f.request('PATCH','/cards/card','owner',{
    expectedVersion:1, dueDate:'2020-01-31', repeat:'daily', repeatZone:'UTC', assigneeIds:[member,owner],
  });
  assert.equal(result.status,200);
  await f.pool.query('UPDATE users SET suspended_at=now() WHERE id=ANY($1::text[])',[[member,owner]]);
  await repeatCards(f.pool);
  assert.equal((await f.pool.query('SELECT id FROM cards')).rowCount,1);
  await f.pool.query('UPDATE users SET suspended_at=NULL WHERE id=$1',[owner]);
  await repeatCards(f.pool);
  const assignments = await f.pool.query("SELECT user_id FROM card_assignees WHERE card_id<>'card'");
  assert.deepEqual(assignments.rows,[{user_id:owner}]);
});

test('a table-only runtime can set a rule and execute the trash trigger', async t => {
  const f = await lifecycleFixture(t, false, true);
  const edit = await f.request('PATCH','/cards/card','owner',{
    expectedVersion:1, dueDate:'2028-01-31', repeat:'weekly', repeatZone:'UTC',
  });
  assert.equal(edit.status,200);
  assert.ok((await f.pool.query("SELECT repeat_rule FROM cards WHERE id='card'")).rows[0].repeat_rule);
  const trash = await f.request('POST','/cards/card/delete','owner',{expectedVersion:2,expectedBoardVersion:await f.version()});
  assert.equal(trash.status,200);
  assert.equal((await f.pool.query("SELECT repeat_rule FROM cards WHERE id='card'")).rows[0].repeat_rule,null);
});

test('9999-12-31 repeat is rejected at PATCH and cleared in Postgres when reached', async t => {
  const f = await lifecycleFixture(t, false, 'create-cards');
  const refused = await f.request('PATCH', '/cards/card', 'owner', {
    expectedVersion: 1, dueDate: '9999-12-31', repeat: 'daily', repeatZone: 'UTC',
  });
  assert.equal(refused.status, 422);
  assert.equal(nextDue('9999-12-31', '9999-12-31', 'daily', 31), null);
  assert.equal(nextDue('9999-12-30', '9999-12-30', 'weekly', 30), null);
  assert.equal(nextDue('9999-12-15', '9999-12-15', 'monthly', 31), null);
  await f.pool.query("UPDATE cards SET due_date='9999-12-31', repeat_rule=$1 WHERE id='card'", [
    { frequency: 'daily', zone: 'UTC', actor: f.actors.owner!.user.id, day: 31 },
  ]);
  const rewrite = (sql: unknown) => typeof sql === 'string'
    ? sql.replaceAll(
        "now() AT TIME ZONE (c.repeat_rule->>'zone')",
        "'9999-12-31T00:00:00Z'::timestamptz AT TIME ZONE (c.repeat_rule->>'zone')",
      )
    : sql;
  const clockPool = {
    query: (...args: unknown[]) => (f.pool.query as any)(rewrite(args[0]), ...args.slice(1)),
    connect: async () => {
      const client = await f.pool.connect();
      return {
        query: (...args: unknown[]) => (client.query as any)(rewrite(args[0]), ...args.slice(1)),
        release: () => client.release(),
      };
    },
  } as unknown as pg.Pool;
  await repeatCards(clockPool);
  const rows = (await f.pool.query('SELECT id, repeat_rule, version FROM cards')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].repeat_rule, null);
  assert.equal(rows[0].version, 2);
});

test('outgoing repeating card keeps approval and actorId activity filters exclude scheduled copies', async t => {
  const f = await lifecycleFixture(t, false, 'create-cards');
  const owner = f.actors.owner!.user.id;
  const member = f.actors.member!.user.id;
  const edit = await f.request('PATCH', '/cards/card', 'owner', {
    expectedVersion: 1, dueDate: '2020-01-31', repeat: 'daily', repeatZone: 'UTC',
  });
  assert.equal(edit.status, 200, await edit.clone().text());
  const approval = { status: 'approved', approverId: member, requesterId: owner };
  await f.pool.query("UPDATE cards SET approval=$1 WHERE id='card'", [approval]);
  await repeatCards(f.pool);
  const cards = (await f.pool.query('SELECT id, repeat_rule, approval FROM cards ORDER BY created_at, id')).rows;
  assert.equal(cards.length, 2);
  const original = cards.find(row => row.id === 'card')!;
  const copy = cards.find(row => row.id !== 'card')!;
  assert.equal(original.repeat_rule, null);
  assert.deepEqual(original.approval, approval);
  assert.ok(copy.repeat_rule);
  assert.equal(copy.approval, null);
  const scheduled = await f.pool.query(
    `SELECT id FROM activity_log WHERE card_id=$1 AND actor_id=$2
       AND action='card_created' AND safe_changes->'source'->>'type'='schedule'`,
    [copy.id, owner],
  );
  assert.equal(scheduled.rowCount, 1);
  const projectFeed = await f.request('GET', `/projects/prj/activity?actorId=${encodeURIComponent(owner)}`, 'owner');
  assert.equal(projectFeed.status, 200);
  const projectItems = ((await projectFeed.json()) as { data: { safeChanges?: { source?: { type?: string } } }[] }).data;
  assert.ok(!projectItems.some(item => item.safeChanges?.source?.type === 'schedule'));
  const workspaceFeed = await f.request('GET', `/workspaces/ws/activity?actorId=${encodeURIComponent(owner)}`, 'owner');
  assert.equal(workspaceFeed.status, 200);
  const workspaceItems = ((await workspaceFeed.json()) as { data: { safeChanges?: { source?: { type?: string } } }[] }).data;
  assert.ok(!workspaceItems.some(item => item.safeChanges?.source?.type === 'schedule'));
  const cardFeed = await f.request('GET', `/cards/${copy.id}/activity`, 'owner');
  assert.equal(cardFeed.status, 200);
  const cardItems = ((await cardFeed.json()) as { data: { safeChanges?: { source?: { type?: string } } }[] }).data;
  assert.ok(cardItems.some(item => item.safeChanges?.source?.type === 'schedule'));
});
