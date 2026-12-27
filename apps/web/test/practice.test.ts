import assert from 'node:assert/strict';
import test from 'node:test';
import type { CreateCardInput, SessionData } from '@flowboard/contracts';
import { advance, beginPractice, inactive, recordPractice, resumePractice } from '../src/lib/practice-state.ts';

function session(accessibleProjects: Partial<SessionData['accessibleProjects'][number]>[], used = 0) {
  return { accessibleProjects, limits: { ownedProjects: { limit: 3, used } } } as SessionData;
}

test('new people can practice, members, viewers and owners at their limit get read-only lessons', () => {
  assert.equal(beginPractice(session([])).step, 'project');
  for (const data of [session([{ role: 'viewer' }, { role: 'member' }]), session([{ role: 'owner' }], 3)]) {
    const run = beginPractice(data);
    assert.equal(run.readOnly, true);
    assert.equal(advance(run).step, 'inbox');
  }
});

test('only a server-marked owned sample can be reused', () => {
  assert.equal(beginPractice(session([{ role: 'owner', id: 'original' }])).step, 'project');
  assert.equal(beginPractice(session([{ role: 'member', id: 'someone', isSample: true }])).readOnly, true);
  assert.equal(beginPractice(session([{ role: 'owner', id: 'mine', isSample: true }])).projectId, 'mine');
});

test('skip bypasses steps that would otherwise ask for edits on unrelated work', () => {
  const start = beginPractice(session([]));
  assert.equal(advance(start).step, 'connections');
  const board = recordPractice(start, { type: 'project', projectId: 'sample' });
  assert.equal(advance(board).step, 'invite');
  assert.equal(recordPractice(board, { type: 'board', projectId: 'other', boardId: 'other' }), board);
});

test('practice follows only the new card, combining saved fields and requiring a move across columns', () => {
  const columns = { ...inactive, step: 'columns' as const, projectId: 'sample', boardId: 'board' };
  assert.equal(recordPractice(columns, { type: 'columns', boardId: 'other' }), columns);
  const card = recordPractice(columns, { type: 'columns', boardId: 'board' });
  const fields: CreateCardInput = { title: 'Picnic', columnId: 'todo', expectedBoardVersion: 1, description: '', priority: 'none', assigneeIds: [], dueDate: null };
  const assigned = recordPractice(card, { type: 'card', boardId: 'board', cardId: 'picnic', fields });
  assert.equal(assigned.step, 'assignee');
  const changes = { assigneeIds: ['me'], priority: 'high' as const, dueDate: '2026-12-27', expectedVersion: 1 };
  assert.equal(recordPractice(assigned, { type: 'update', cardId: 'other', fields: changes }), assigned);
  const move = recordPractice(assigned, { type: 'update', cardId: 'picnic', fields: changes });
  assert.equal(move.step, 'move');
  assert.equal(recordPractice(move, { type: 'move', cardId: 'picnic', columnId: 'todo' }), move);
  assert.equal(recordPractice(move, { type: 'move', cardId: 'picnic', columnId: 'doing' }).step, 'invite');
});

test('import in another board and invitation in another project cannot complete practice', () => {
  const invite = { ...inactive, step: 'invite' as const, projectId: 'sample', boardId: 'one' };
  assert.equal(recordPractice(invite, { type: 'invite', projectId: 'other' }), invite);
  const upload = advance(advance(invite));
  assert.equal(recordPractice(upload, { type: 'import', boardId: 'two' }), upload);
  assert.equal(recordPractice(upload, { type: 'import', boardId: 'one' }).step, 'inbox');
});


test('reload resumes the exact step only for a sample still owned by this person', () => {
  const live = session([{ role: 'owner', id: 'sample', isSample: true }]);
  const project = recordPractice(beginPractice(session([])), { type: 'project', projectId: 'sample' });
  const board = recordPractice(project, { type: 'board', projectId: 'sample', boardId: 'board' });
  assert.equal(resumePractice(JSON.stringify(beginPractice(session([]))), live).step, 'board');
  assert.deepEqual(resumePractice(JSON.stringify(board), live), board);
  assert.equal(resumePractice(JSON.stringify(board), session([{ role: 'owner', id: 'sample' }])), inactive);
  assert.equal(resumePractice(JSON.stringify(board), session([{ role: 'viewer', id: 'sample', isSample: true }])), inactive);
  assert.equal(resumePractice('damaged', live), inactive);
  assert.equal(resumePractice(null, live), inactive);
});

test('skipping all remaining lessons still allows sample cleanup, then ends', () => {
  let run = beginPractice(session([{ role: 'owner', id: 'kept', isSample: true }]));
  for (let i = 0; i < 20 && run.step !== 'finish'; i++) run = advance(run);
  assert.equal(run.step, 'finish');
  assert.equal(run.projectId, 'kept');
  assert.equal(advance(run), inactive);
});

test('ordinary creation keeps its payload, sample creation opts in and deletion sends exact name and retry key', async () => {
  const { api } = await import('../src/lib/api.ts');
  const original = globalThis.fetch;
  const sent: unknown[] = [];
  globalThis.fetch = async (url, options) => {
    sent.push([url, options?.method, new Headers(options?.headers).get('Idempotency-Key'), JSON.parse(String(options?.body))]);
    return Response.json({ data: { id: 'demo', name: 'Practice', isSample: true } });
  };
  try {
    await api.createOwnProject({ name: 'Regular' }, 'normal-create-key');
    await api.createOwnProject({ name: 'Practice', isSample: true }, 'sample-create-key');
    await api.deleteSample('demo /1', 'Practice', 'sample-delete-key');
    assert.deepEqual(sent, [
      ['/api/v1/projects', 'POST', 'normal-create-key', { name: 'Regular' }],
      ['/api/v1/projects', 'POST', 'sample-create-key', { name: 'Practice', isSample: true }],
      ['/api/v1/projects/demo%20%2F1', 'DELETE', 'sample-delete-key', { name: 'Practice' }],
    ]);
  } finally { globalThis.fetch = original; }
});

test('read-only calendar uses a board even when the first project has none', () => {
  const run = beginPractice(session([
    { id: 'empty', role: 'viewer', defaultBoardId: null },
    { id: 'team', role: 'member', defaultBoardId: 'shared' },
  ]));
  assert.equal(run.projectId, 'team');
  assert.equal(run.boardId, 'shared');
  assert.equal(run.readOnly, true);
});
