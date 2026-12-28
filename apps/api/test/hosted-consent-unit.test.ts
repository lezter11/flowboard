import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedHostedScopes } from '../src/adapters/hosted-oauth.ts';
import { hostedMcpDecisionInputSchema } from '@flowboard/contracts';

test('omission grants reads only, creation needs explicit approval and a matching request', () => {
  const decision = hostedMcpDecisionInputSchema.parse({decision:'allow', csrfToken:'x'.repeat(43), projectId:'prj'});
  const requested = ['cards:read', 'cards:create','offline_access'];
  assert.deepEqual(approvedHostedScopes(requested, decision.allowCreate), ['cards:read','offline_access']);
  assert.deepEqual(approvedHostedScopes(requested,true), requested);
  assert.deepEqual(approvedHostedScopes(['cards:read'],true), ['cards:read']);
  assert.throws(() => approvedHostedScopes(['cards:create','offline_access']));
  assert.throws(() => hostedMcpDecisionInputSchema.parse({...decision,allowCreate:'true'}));
});

test('creation and changes require independent explicit grants on a matching request', () => {
  const requested = ['cards:read', 'cards:create', 'cards:change', 'offline_access'];
  assert.deepEqual(approvedHostedScopes(requested), ['cards:read', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, true), ['cards:read', 'cards:create', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, false, true), ['cards:read', 'cards:change', 'offline_access']);
  assert.deepEqual(approvedHostedScopes(requested, true, true), requested);
  assert.deepEqual(approvedHostedScopes(['cards:read'], false, true), ['cards:read']);
  assert.throws(() => approvedHostedScopes(['cards:change', 'offline_access']));
  assert.throws(() => hostedMcpDecisionInputSchema.parse({decision:'allow', csrfToken:'x'.repeat(43), projectId:'p', allowChange:'true'}));
});

test('machine assignment denies field editing and replacement lists', async () => {
  const { machineAssignmentInputSchema } = await import('@flowboard/contracts');
  const one = { userId: 'person', assigned: false, expectedVersion: 5 };
  assert.deepEqual(machineAssignmentInputSchema.parse(one), one);
  for (const extra of [{ title: 'Denied' }, { assigneeIds: [] }, { expectedVersion: -1 }, { assigned: 'false' }]) {
    assert.equal(machineAssignmentInputSchema.safeParse({ ...one, ...extra }).success, false);
  }
});
