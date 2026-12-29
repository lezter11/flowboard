import assert from 'node:assert/strict';
import test from 'node:test';
import { getBoardSnapshot, listBoardCards } from '../src/adapters/boards.ts';
import { searchProjectCards } from '../src/adapters/cards.ts';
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
