import assert from 'node:assert/strict';
import test from 'node:test';
import { getBoardSnapshot, listBoardCards } from '../src/adapters/boards.ts';
import { waitForBlockedQuery } from './support/lock-wait.ts';
import { getCard, searchProjectCards } from '../src/adapters/cards.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('snapshot and column pages count each related row once and keep the next card separate', async t => {
  const f = await lifecycleFixture(t);
  const owner = f.actors.owner!.user.id;
  const member = f.actors.member!.user.id;
  await f.pool.query(`INSERT INTO cards
    (id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at)
    VALUES ('later','ws','prj','brd','col2','Later','medium',2000,'active',now(),now())`);
  await f.pool.query(`INSERT INTO comments
    (id,workspace_id,project_id,card_id,author_id,body,created_at,updated_at,deleted_at)
    SELECT 'c'||i,'ws','prj','card',$1,'Message',now(),now(),CASE WHEN i=3 THEN now() END
    FROM generate_series(1,3) i`, [member]);
  await f.pool.query(`INSERT INTO card_images
    (workspace_id,project_id,card_id,uploader_id,id,filename,byte_length,content_type,storage_key,sha256,created_at,updated_at)
    VALUES ('ws','prj','card',$1,'img','photo.png',1,'image/png','test/photo',repeat('a',64),now(),now())`, [member]);
  await f.pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    SELECT 'card',id,'ws','prj',now() FROM users WHERE id=ANY($1::text[])`, [[owner, member]]);

  const snapshot = await getBoardSnapshot(f.pool, 'brd', owner, { cardLimitPerColumn: 1 });
  const column = snapshot.columns.find(c => c.id === 'col2')!;
  const query = { columnId: 'col2', limit: 1 };
  const first = await listBoardCards(f.pool, 'brd', query, owner);
  for (const cards of [column.cards, first.data]) {
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.id, 'card');
    assert.equal(cards[0]!.commentCount, 2);
    assert.equal(cards[0]!.imageCount, 1);
    assert.deepEqual(cards[0]!.assigneeIds, [owner, member].sort());
  }
  assert.ok(column.nextCursor);
  const next = await listBoardCards(f.pool, 'brd', { ...query, cursor: column.nextCursor }, owner);
  assert.equal(next.data[0]!.id, 'later');
  assert.equal(next.data[0]!.commentCount, 0);
  assert.equal(next.data[0]!.imageCount, 0);
  assert.deepEqual(next.data[0]!.assigneeIds, []);
  assert.equal(next.nextCursor, null);
});

test('0039 indexes both substring search fields and preserves short and mixed-case matches', async t => {
  const f = await lifecycleFixture(t);
  const indexes = await f.pool.query(`SELECT indexdef FROM pg_indexes
    WHERE schemaname=current_schema() AND tablename='cards' AND indexdef LIKE '%gin_trgm_ops%'`);
  assert.equal(indexes.rows.length, 2);
  for (const field of ['title', 'description']) {
    assert.ok(indexes.rows.some(row => row.indexdef.includes('USING gin (' + field + ' ')));
  }
  await f.pool.query("UPDATE cards SET title='Discussion', description='Winter shipment' WHERE id='card'");
  for (const query of ['SCU', 'ter SHIP', 'ip']) {
    const result = await searchProjectCards(f.pool, 'prj', { query }, f.actors.owner!.user.id);
    assert.deepEqual(result.data.map(card => card.id), ['card']);
  }
});

test('snapshot filters only matching counts and excludes removed, duplicate and completed work from due totals', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query(`INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,created_at,updated_at)
    VALUES ('done','ws','prj','brd','Done','#64748b','done',2,now(),now()),
           ('gone','ws','prj','brd','Gone','#64748b','todo',3,now(),now())`);
  await f.pool.query("UPDATE columns SET deleted_at=now() WHERE id='gone'");
  await f.pool.query("UPDATE cards SET due_date=(now() AT TIME ZONE 'UTC')::date - 1 WHERE id='card'");
  await f.pool.query(`INSERT INTO cards
    (id,workspace_id,project_id,board_id,column_id,title,priority,position,state,due_date,duplicate_of_card_id,created_at,updated_at)
    SELECT id,'ws','prj','brd',col,'Other','medium',pos,state,(now() AT TIME ZONE 'UTC')::date + days,original,now(),now()
    FROM (VALUES ('today','col2',2000,'active',0,NULL),('week','col2',3000,'active',7,NULL),
      ('later','col2',4000,'active',8,NULL),('copy','col2',5000,'active',-1,'card'),
      ('trash','col2',6000,'trashed',-1,NULL),('finished','done',7000,'active',-1,NULL))
    AS fixture(id,col,pos,state,days,original)`);
  const board = await getBoardSnapshot(f.pool, 'brd', f.actors.owner!.user.id, {
    titleQuery: 'iscuss', priority: 'medium', due: 'overdue',
  });
  assert.deepEqual(board.columns.map(c => [c.id, c.activeCardCount, c.matchingCardCount, c.cards.map(card => card.id)]),
    [['col', 0, 0, []], ['col2', 4, 1, ['card']], ['done', 1, 0, []]]);
  assert.deepEqual(board.totals, { activeCardCount: 5, matchingCardCount: 1, overdueCount: 1, dueSoonCount: 2 });
});

test('undated and assigned snapshot counts agree with independent reads of live cards', async t => {
  const f = await lifecycleFixture(t);
  const owner = f.actors.owner!.user.id;
  const member = f.actors.member!.user.id;
  await f.pool.query(`INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,created_at,updated_at)
    VALUES ('gone','ws','prj','brd','Removed','#64748b','todo',2,now(),now())`);
  await f.pool.query(`INSERT INTO cards
    (id,workspace_id,project_id,board_id,column_id,title,priority,position,state,due_date,duplicate_of_card_id,created_at,updated_at)
    SELECT id,'ws','prj','brd',col,id,'medium',pos,state,(now() AT TIME ZONE 'UTC')::date + days,original,now(),now()
    FROM (VALUES ('late','col2',2000,'active',-1,NULL), ('soon','col2',3000,'active',1,NULL),
      ('copy','col2',4000,'active',NULL,'card'), ('trash','col2',5000,'trashed',NULL,NULL),
      ('removed','gone',6000,'trashed',-1,NULL)) AS fixture(id,col,pos,state,days,original)`);
  await f.pool.query("UPDATE columns SET deleted_at=now() WHERE id='gone'");
  await f.pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    SELECT id,$1,'ws','prj',now() FROM cards WHERE id <> 'soon'`, [member]);
  const live = `FROM cards WHERE board_id='brd' AND state='active' AND duplicate_of_card_id IS NULL
    AND column_id IN (SELECT id FROM columns WHERE board_id='brd' AND deleted_at IS NULL)`;
  const count = async (condition: string) => (await f.pool.query('SELECT count(*)::int n ' + live + ' AND ' + condition)).rows[0].n;
  const today = "(now() AT TIME ZONE 'UTC')::date";
  const activeCardCount = await count('true');
  const overdueCount = await count('due_date < ' + today);
  const dueSoonCount = await count('due_date BETWEEN ' + today + ' AND ' + today + ' + 7');
  for (const [filter, condition] of [
    [{ due: 'none' }, 'due_date IS NULL'],
    [{ assigneeId: member }, "id IN (SELECT card_id FROM card_assignees WHERE user_id=$1)"],
  ] as const) {
    const expected = await f.pool.query('SELECT id ' + live + ' AND ' + condition + ' ORDER BY position',
      'assigneeId' in filter ? [member] : []);
    const snapshot = await getBoardSnapshot(f.pool, 'brd', owner, filter);
    assert.deepEqual(snapshot.columns.map(c => [c.id, c.activeCardCount, c.matchingCardCount]),
      [['col', 0, 0], ['col2', activeCardCount, expected.rowCount]]);
    assert.deepEqual(snapshot.columns.flatMap(c => c.cards.map(card => card.id)), expected.rows.map(r => r.id));
    assert.deepEqual(snapshot.totals, { activeCardCount, matchingCardCount: expected.rowCount, overdueCount, dueSoonCount });
  }
  // PostgreSQL never lets a board lose its last column, so an empty board is one that never had any.
  await f.pool.query("INSERT INTO boards(id,workspace_id,project_id,name,created_at,updated_at) VALUES ('bare','ws','prj','Bare',now(),now())");
  const empty = await getBoardSnapshot(f.pool, 'bare', owner, { due: 'none' });
  assert.deepEqual(empty.columns, []);
  assert.deepEqual(empty.totals, { activeCardCount: 0, matchingCardCount: 0, overdueCount: 0, dueSoonCount: 0 });
});

test('card details include related writes committed while FOR SHARE waits', async t => {
  const f = await lifecycleFixture(t);
  const member = f.actors.member!.user.id;
  const writer = await f.pool.connect();
  const reader = await f.pool.connect();
  try {
    await writer.query('BEGIN');
    await writer.query("SELECT id FROM cards WHERE id='card' FOR UPDATE");
    await reader.query('BEGIN');
    const answer = getCard(reader, 'card', f.actors.owner!.user.id);
    await waitForBlockedQuery(writer, '%FROM cards%FOR SHARE%');
    await writer.query(`INSERT INTO comments(id,workspace_id,project_id,card_id,author_id,body,created_at,updated_at)
      VALUES ('new','ws','prj','card',$1,'Message',now(),now())`, [member]);
    await writer.query(`INSERT INTO card_images
      (workspace_id,project_id,card_id,uploader_id,id,filename,byte_length,content_type,storage_key,sha256,created_at,updated_at)
      VALUES ('ws','prj','card',$1,'img','photo.png',1,'image/png','test/photo',repeat('a',64),now(),now())`, [member]);
    await writer.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES ('card',$1,'ws','prj',now())", [member]);
    await writer.query('COMMIT');
    const { card } = await answer;
    assert.equal(card.commentCount, 1);
    assert.equal(card.imageCount, 1);
    assert.deepEqual(card.assigneeIds, [member]);
  } finally {
    await writer.query('ROLLBACK');
    await reader.query('ROLLBACK');
    writer.release();
    reader.release();
  }
});
