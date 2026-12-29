import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInvitationSessions, invitationSelection, invitedBoards, switchInvitationProject, invitationActions, invitationDeliveryText } from '../src/lib/invitation-state.ts';
import type { Invitation } from '@flowboard/contracts';
const row = {id:'i',role:'manager',status:'pending',expiresAt:'2030-01-01',delivery:{status:'failed',canRetry:true}} as Invitation;
test('delivery labels never infer delivery from absent or queued summaries',()=>{
  assert.equal(invitationDeliveryText(undefined),'Email delivery unknown');
  assert.equal(invitationDeliveryText({status:'pending',canRetry:false}),'Email queued');
  assert.equal(invitationDeliveryText({status:'delivered',canRetry:false}),'Email delivered');
});
test('row actions honor manager targets, failed retry hints, expiry and archive',()=>{
  assert.equal(invitationActions('manager',row).resend,false);
  assert.equal(invitationActions('owner',row).retryDelivery,true);
  assert.equal(invitationActions('owner',{...row,delivery:{status:'failed',canRetry:false}}).retryDelivery,false);
  assert.equal(invitationActions('owner',{...row,status:'expired'}).resend,false);
  assert.equal(invitationActions('owner',{...row,status:'expired'}).createNew,true);
  assert.equal(invitationActions('owner',row,true).revoke,false);
  assert.equal(invitationActions('viewer',row).createNew,false);
});
test('same actor/project remount retains unknown request; another actor/project sees no draft',async()=>{
  const sessions=createInvitationSessions(), a=sessions.forProject('alice','project');
  a.update({email:'original@example.com',operation:{action:'resend',id:'old',email:'original@example.com'}});
  await assert.rejects(a.command.run(a.get().operation!,async()=>{throw new TypeError('lost response');}));
  assert.equal(sessions.forProject('alice','project').command.unresolved(),true);
  assert.equal(sessions.forProject('alice','project').get().email,'original@example.com');
  assert.equal(sessions.forProject('bob','project').get().operation,null);
  assert.equal(sessions.forProject('alice','other').get().email,'');
  assert.equal('token' in a.get(),false);
});

test('invite from a board, sole board, explicit empty choice and lost access', () => {
  const available = [{id:'a'}, {id:'b'}];
  assert.deepEqual(invitationSelection(available, undefined, 'b'), ['b']);
  assert.deepEqual(invitationSelection(available), []);
  assert.deepEqual(invitationSelection([{id:'a'}]), ['a']);
  assert.deepEqual(invitationSelection([{id:'a'}], [], 'a'), []);
  assert.deepEqual(invitationSelection(available, ['a', 'lost']), ['a']);
});

test('switching projects keeps addresses and allowed roles, resets board choices', () => {
  const draft = {email:'one@example.com\ntwo@example.com', role:'manager' as const, boardIds:['a']};
  assert.deepEqual(switchInvitationProject(draft, 'manager'), {email:draft.email, role:'member', boardIds:undefined});
  assert.equal(switchInvitationProject(draft, 'owner').role, 'manager');
  assert.equal(switchInvitationProject({...draft,role:'viewer'}, 'manager').role, 'viewer');
});

test('an unknown create and a paused batch retain their original boards across draft changes', async () => {
  const sessions = createInvitationSessions();
  const session = sessions.forProject('alice','first');
  const input = {email:'a@example.com',role:'member' as const,boardIds:['b','a']};
  session.update({email:input.email,boardIds:input.boardIds,operation:{action:'create',input}});
  let originalKey = '';
  await assert.rejects(session.command.run(session.get().operation!, async (_, key) => {
    originalKey = key;
    throw new TypeError('lost response');
  }));
  input.boardIds.pop();
  session.update({boardIds:['c']});
  const restored = sessions.forProject('alice','first');
  await restored.command.retry(async (op, key) => {
    assert.equal(key, originalKey);
    assert.equal(op.action, 'create');
    assert.deepEqual(op.input.boardIds, ['b','a']);
  });
  restored.update({operation:null,batch:{rows:[],role:'member',running:false,boardIds:input.boardIds}});
  input.boardIds.push('c');
  assert.deepEqual(restored.get().batch?.boardIds, ['b']);
  assert.deepEqual(sessions.forProject('alice','second').get().boardIds, undefined);
});
test('history names two boards and only counts the ones this person cannot open',()=>{
  const boards = ['Test board','Design','Launch'].map(name => ({ id: name, name }));
  assert.equal(invitedBoards({ boards: boards.slice(0, 2) }), 'Test board, Design');
  assert.equal(invitedBoards({ boards, otherBoards: 1 }), 'Test board, Design +2 more');
  assert.equal(invitedBoards({ boards: [], otherBoards: 1 }), '1 board you can’t open');
  assert.equal(invitedBoards({}), 'No boards');
});
