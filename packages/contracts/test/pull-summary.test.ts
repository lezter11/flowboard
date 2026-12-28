import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardSummarySchema, PULL_REQUEST_STATES } from '../src/index.ts';

test('a card carries only the latest pull request state and a positive total', () => {
  const summary = cardSummarySchema.shape.pullRequest;
  assert.equal(summary.parse(undefined), undefined);
  for (const state of PULL_REQUEST_STATES) {
    assert.deepEqual(summary.parse({ state, count: 3, title: 'private' }), { state, count: 3 });
  }
  assert.equal(summary.safeParse({ state: 'merged', count: 0 }).success, false);
  assert.equal(summary.safeParse({ state: 'unknown', count: 1 }).success, false);
});
