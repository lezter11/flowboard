import assert from 'node:assert/strict';
import test from 'node:test';
import { sameDraftScope } from '../src/lib/navigation-state.ts';

test('tidying the address of one board does not ask about unsaved work; changing boards does', () => {
  assert.equal(sameDraftScope('/board?id=a&boards=a', '/board?id=a'), true);
  assert.equal(sameDraftScope('/board?id=a', '/board?id=a&view=calendar&month=2026-12'), true);
  assert.equal(sameDraftScope('/board?id=a&boards=a', '/board?id=b'), false);
  assert.equal(sameDraftScope('/board?id=a&boards=a,b', '/board?id=a'), false);
  assert.equal(sameDraftScope('/board?id=a', '/board?id=a&boards=b'), false);
});

test('a project name can leave Overview for a board even with the same project id', () => {
  assert.equal(sameDraftScope('/project?id=p', '/project?id=p&openBoard=1'), false);
});
