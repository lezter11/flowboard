import assert from 'node:assert/strict';
import test from 'node:test';
import { createDueReminders } from '../src/services/card-notifications.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

type Fixture = Awaited<ReturnType<typeof lifecycleFixture>>;
const data = async (response: Response, status = 200) => {
  assert.equal(response.status, status, await response.clone().text());
  return (await response.json() as { data: Record<string, any> }).data;
};
const alerts = async (f: Fixture, actor: string, type?: string) =>
  (await f.pool.query<{ type: string; title: string; body: string; link: string; read: boolean }>(
    'SELECT type,title,body,link,read FROM notifications WHERE user_id=$1 AND ($2::text IS NULL OR type=$2) ORDER BY created_at,id',
    [f.actors[actor]!.user.id, type ?? null])).rows;
const id = (f: Fixture, actor: string) => f.actors[actor]!.user.id;
const inbox = async (f: Fixture, actor: string) =>
  (await data(await f.request('GET', '/notifications', actor))) as unknown as Array<{ type: string; title: string; link: string; read: boolean }>;

test('people are told once when someone else assigns them, and never about their own action', async t => {
  const f = await lifecycleFixture(t);
  const assign = (version: number, people: string[], actor = 'manager', key?: string, title?: string) =>
    f.request('PATCH', '/cards/card', actor, { expectedVersion: version, assigneeIds: people.map(p => id(f, p)), ...(title ? { title } : {}) }, key);

  const responses = await Promise.all([assign(1, ['member', 'manager'], 'manager', 'assign-people-key-0001'), assign(1, ['member', 'manager'], 'manager', 'assign-people-key-0001')]);
  for (const response of responses) assert.equal(response.status, 200);
  assert.deepEqual(await alerts(f, 'member'), [{ type: 'assigned', title: 'Discussion', body: 'You were assigned to this card.', link: '/projects/prj/boards/brd?cardId=card', read: false }]);
  assert.deepEqual(await alerts(f, 'manager'), [], 'assigning yourself is not news');
  assert.deepEqual((await inbox(f, 'member')).map(n => n.type), ['assigned']);

  // Saving other fields or the same people again adds nothing.
  await data(await assign(2, ['member', 'manager'], 'owner'));
  await data(await f.request('PATCH', '/cards/card', 'owner', { expectedVersion: 3, title: 'Renamed' }));
  assert.equal((await alerts(f, 'member')).length, 1);

  // Taking someone off settles the unread alert. Adding them again is news, under the current title.
  await data(await assign(4, ['manager'], 'owner'));
  assert.deepEqual((await alerts(f, 'member')).map(n => n.read), [true]);
  await data(await assign(5, ['manager', 'member'], 'owner', undefined, 'Renamed twice'));
  assert.deepEqual((await alerts(f, 'member')).map(n => [n.title, n.read]).sort(), [['Discussion', true], ['Renamed twice', false]]);
});

test('a refused assignment leaves no alert, and losing board access hides an existing one', async t => {
  const f = await lifecycleFixture(t);
  assert.equal((await f.request('PATCH', '/cards/card', 'manager', { expectedVersion: 9, assigneeIds: [id(f, 'member')] })).status, 409);
  assert.equal((await f.request('PATCH', '/cards/card', 'viewer', { expectedVersion: 1, assigneeIds: [id(f, 'member')] })).status, 403);
  assert.notEqual((await f.request('PATCH', '/cards/card', 'manager', { expectedVersion: 1, assigneeIds: [id(f, 'outsider')] })).status, 200);
  assert.deepEqual(await alerts(f, 'member'), []);
  assert.deepEqual(await alerts(f, 'outsider'), []);

  await data(await f.request('PATCH', '/cards/card', 'manager', { expectedVersion: 1, assigneeIds: [id(f, 'member')] }));
  assert.equal((await inbox(f, 'member')).length, 1);
  await f.pool.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1", [id(f, 'member')]);
  assert.equal((await inbox(f, 'member')).length, 0);
});

test('a card created with assignees tells them', async t => {
  const f = await lifecycleFixture(t);
  const created = await data(await f.request('POST', '/boards/brd/cards', 'member', {
    title: 'New poster', columnId: 'col', expectedBoardVersion: await f.version(), assigneeIds: [id(f, 'member'), id(f, 'manager')],
  }), 201);
  assert.deepEqual((await alerts(f, 'manager')).map(n => [n.title, n.link]), [['New poster', `/projects/prj/boards/brd?cardId=${created.id}`]]);
  assert.deepEqual(await alerts(f, 'member'), []);
});

test('due reminders arrive the day before and on the day, once each, in the workspace morning', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query("UPDATE workspaces SET timezone='Asia/Kolkata' WHERE id='ws'");
  await f.pool.query("UPDATE cards SET due_date='2026-12-28' WHERE id='card'");
  for (const who of ['member', 'owner']) await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(f, who)]);
  const at = (iso: string, limit?: number) => createDueReminders(f.pool, { now: new Date(iso), ...(limit ? { limit } : {}) });

  assert.equal((await at('2026-12-26T06:00:00Z')).created, 0, 'two days before');
  assert.equal((await at('2026-12-27T02:29:00Z')).created, 0, '07:59 in Kolkata is too early');
  // One at a time proves a small batch makes progress; overlapping runs prove no duplicates.
  assert.equal((await at('2026-12-27T02:30:00Z', 1)).created, 1);
  const overlap = await Promise.all([at('2026-12-27T02:35:00Z'), at('2026-12-27T02:35:00Z'), at('2026-12-27T02:35:00Z')]);
  assert.equal(overlap.reduce((sum, run) => sum + run.created, 0), 1);
  assert.equal((await at('2026-12-27T17:00:00Z')).created, 0, 'the same day again');
  assert.deepEqual((await alerts(f, 'member', 'due')).map(n => [n.title, n.body]), [['Discussion', 'This card is due tomorrow.']]);
  assert.equal((await at('2026-12-28T03:00:00Z')).created, 2);
  assert.deepEqual((await alerts(f, 'member', 'due')).map(n => [n.body, n.read]), [['This card is due tomorrow.', true], ['This card is due today.', false]], 'today replaces tomorrow');
  assert.equal((await at('2026-12-29T06:00:00Z')).created, 0, 'overdue cards do not nag');
  assert.deepEqual((await inbox(f, 'member')).map(n => n.type), ['due', 'due']);

  await f.pool.query("UPDATE cards SET due_date='2026-12-30' WHERE id='card'");
  assert.equal((await at('2026-12-29T06:00:00Z')).created, 2, 'a new date gets its own reminders');
});

test('due reminders skip finished, hidden, archived and inaccessible work', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query("UPDATE cards SET due_date='2026-12-28' WHERE id='card'");
  await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(f, 'member')]);
  const now = new Date('2026-12-27T10:00:00Z');
  const blocked: Array<[string, string]> = [
    ["UPDATE columns SET category='done' WHERE id='col2'", "UPDATE columns SET category='todo' WHERE id='col2'"],
    ["UPDATE boards SET archived=TRUE WHERE id='brd'", "UPDATE boards SET archived=FALSE WHERE id='brd'"],
    ["UPDATE projects SET archived=TRUE WHERE id='prj'", "UPDATE projects SET archived=FALSE WHERE id='prj'"],
    ["UPDATE project_memberships SET status='removed' WHERE id='pm_member'", "UPDATE project_memberships SET status='active' WHERE id='pm_member'"],
    ["DELETE FROM board_grants WHERE user_id=(SELECT id FROM users WHERE email='retention-member@flowboard.example')", 'SELECT 1'],
  ];
  for (const [hide, show] of blocked) {
    await f.pool.query(hide);
    assert.equal((await createDueReminders(f.pool, { now })).created, 0, hide);
    await f.pool.query(show);
    // Removing a person also removes their board access, so give it back for the next case.
    await f.pool.query(`INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('brd','prj','ws',$1,$2) ON CONFLICT DO NOTHING`, [id(f, 'member'), id(f, 'owner')]);
  }
  assert.equal((await createDueReminders(f.pool, { now })).created, 1);
});

test('moving the due date or finishing the card clears due alerts that are no longer true', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query("UPDATE cards SET due_date='2026-12-28' WHERE id='card'");
  await f.pool.query("UPDATE columns SET category='done' WHERE id='col'");
  await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(f, 'member')]);
  const remind = (iso: string) => createDueReminders(f.pool, { now: new Date(iso) });
  const unread = async () => (await alerts(f, 'member', 'due')).filter(n => !n.read).length;
  await remind('2026-12-27T10:00:00Z');
  await data(await f.request('PATCH', '/cards/card', 'member', { expectedVersion: 1, title: 'Same date' }));
  assert.equal(await unread(), 1, 'other edits leave the alert alone');
  await data(await f.request('PATCH', '/cards/card', 'member', { expectedVersion: 2, dueDate: '2027-02-10' }));
  assert.equal(await unread(), 0);
  await remind('2027-02-09T10:00:00Z');
  assert.equal(await unread(), 1);
  await data(await f.request('POST', '/cards/card/move', 'member', { toColumnId: 'col', previousCardId: null, nextCardId: null, expectedVersion: 3, expectedBoardVersion: await f.version() }));
  assert.equal(await unread(), 0);
});

test('undoing a move to Done brings the reminder back once', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query("UPDATE columns SET category='done' WHERE id='col'");
  await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(f, 'member')]);
  // Noon UTC today, whatever the clock says, so the reminder's own time is recent.
  const now = new Date(); now.setUTCHours(12, 0, 0, 0);
  await f.pool.query("UPDATE cards SET due_date=($1::timestamptz AT TIME ZONE 'UTC')::date WHERE id='card'", [now]);
  const unread = async () => (await alerts(f, 'member', 'due')).filter(n => !n.read).length;
  const move = async (to: string, version: number) => data(await f.request('POST', '/cards/card/move', 'member', { toColumnId: to, previousCardId: null, nextCardId: null, expectedVersion: version, expectedBoardVersion: await f.version() }));
  await createDueReminders(f.pool, { now });
  assert.equal(await unread(), 1);
  await move('col', 1);
  assert.equal(await unread(), 0);
  assert.equal((await createDueReminders(f.pool, { now })).created, 0, 'a finished card stays quiet');
  await move('col2', 2);
  assert.equal((await createDueReminders(f.pool, { now })).created, 1);
  assert.equal((await createDueReminders(f.pool, { now })).created, 0);
  assert.equal((await alerts(f, 'member', 'due')).length, 1);
});

test('a reminder run leaves a card alone while its due date is being saved', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query("UPDATE cards SET due_date='2026-12-28' WHERE id='card'");
  await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(f, 'member')]);
  const now = new Date('2026-12-27T10:00:00Z');
  const saving = await f.pool.connect();
  try {
    await saving.query('BEGIN');
    await saving.query("UPDATE cards SET due_date='2027-02-10' WHERE id='card'");
    assert.equal((await createDueReminders(f.pool, { now })).created, 0);
    await saving.query('COMMIT');
  } finally { saving.release(); }
  assert.equal((await createDueReminders(f.pool, { now })).created, 0);
  assert.deepEqual(await alerts(f, 'member', 'due'), []);
});
