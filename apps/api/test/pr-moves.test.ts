import assert from 'node:assert/strict';
import test from 'node:test';
import { moveTrigger } from '../src/adapters/pr-moves.ts';

test('only first opens and transitions to merged can move a card', () => {
  const opened = { action:'opened', state:'open', fromPublicFork:false } as const;
  const merged = { ...opened, action:'closed', state:'merged' } as const;
  assert.equal(moveTrigger(opened), 'opened');
  assert.equal(moveTrigger({ ...opened, state:'draft' }), 'opened');
  assert.equal(moveTrigger(opened, 'open'), null);
  assert.equal(moveTrigger({ ...opened, action:'reopened' }, 'closed'), null);
  assert.equal(moveTrigger({ ...opened, action:'edited' }), null);
  assert.equal(moveTrigger({ ...merged, state:'closed' }, 'open'), null);
  assert.equal(moveTrigger(merged, 'open'), 'merged');
  assert.equal(moveTrigger(merged, 'merged'), null);
  assert.equal(moveTrigger({ ...merged, fromPublicFork:true }, 'open'), null);
});
