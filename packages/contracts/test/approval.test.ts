import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalInputSchema } from '../src/cards.ts';

test('only requests select a single approver, decisions require a version', () => {
  const ask = { action: 'request', approverId: 'viewer', expectedVersion: 1 };
  assert.ok(approvalInputSchema.safeParse(ask).success);
  assert.ok(!approvalInputSchema.safeParse({ ...ask, approverId: ['a', 'b'] }).success);
  for (const action of ['approved', 'changes']) {
    assert.ok(approvalInputSchema.safeParse({ action, expectedVersion: 2 }).success);
    assert.ok(!approvalInputSchema.safeParse({ action }).success);
    assert.ok(!approvalInputSchema.safeParse({ ...ask, action }).success);
  }
});
