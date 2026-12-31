import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { getBoardSnapshot, listBoardCards } from '../src/adapters/boards.ts';

test('board reads correlate detail lookups to the selected page and bound snapshot work per column', async () => {
  const pages: string[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("to_regclass('project_github_connections')")) return { rows: [{ ready: true }] };
    if (sql.includes('AS board') && sql.includes('ROW_NUMBER()')) {
      pages.push(sql);
      assert.equal(params.at(-1), 5);
      return { rows: [{ board: {
        bRes: [{ id:'board', project_id:'project', created_at:new Date(0), updated_at:new Date(0), timezone:'UTC' }],
        colsRes: [], cardsQueryRes: [], peopleRes: [], names: [],
      } }] };
    }
    if (/FROM boards b|SELECT p.id, w.owner_id/.test(sql)) {
      return { rows: [{ id: 'board', project_id: 'project', owner_id: 'actor', created_at: new Date(0), updated_at: new Date(0), timezone: 'UTC' }] };
    }
    if (sql.includes('AS comment_count')) {
      pages.push(sql);
      if (sql.includes('ROW_NUMBER()')) assert.equal(params.at(-1), 5);
    }
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as pg.Pool;
  await getBoardSnapshot(pool, 'board', 'actor', { cardLimitPerColumn: 5 });
  await listBoardCards(pool, 'board', { limit: 5 }, 'actor');
  assert.equal(pages.length, 2);
  for (const sql of pages) {
    assert.doesNotMatch(sql, /GROUP BY card_id/i);
    assert.match(sql, /cp\.card_id = (f|page)\.id AND cp\.project_id = \1\.project_id AND cp\.workspace_id = \1\.workspace_id/);
    assert.match(sql, /ORDER BY pr\.github_updated_at DESC, pr\.id LIMIT 1/);
    assert.doesNotMatch(sql, /pr\.(title|repository|url|author_login)/);
    for (const relation of ['comments', 'card_images', 'card_assignees']) {
      assert.match(sql, new RegExp('FROM ' + relation + String.raw`\s+WHERE card_id = (f|page)\.id`));
    }
  }
});
