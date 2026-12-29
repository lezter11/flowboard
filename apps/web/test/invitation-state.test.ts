import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInvitationSessions, invitationSelection, invitationTarget, invitedBoards, moveInvitationDraft, invitationActions, invitationDeliveryText } from '../src/lib/invitation-state.ts';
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

test('switching projects moves typed addresses, resets boards and lowers a role the person cannot give', () => {
  const empty = {email:'', role:'member' as const, operation:null};
  const draft = {...empty, email:'one@example.com\ntwo@example.com', role:'manager' as const, boardIds:['a']};
  assert.deepEqual(moveInvitationDraft(draft, empty, 'manager'), {email:draft.email, role:'member', boardIds:undefined});
  assert.equal(moveInvitationDraft(draft, empty, 'owner')?.role, 'manager');
  assert.equal(moveInvitationDraft({...draft,role:'viewer'}, empty, 'manager')?.role, 'viewer');
});

test('switching projects never changes what was already started there', () => {
  const empty = {email:'', role:'member' as const, operation:null};
  const viewer = {...empty, email:'b@example.com', role:'viewer' as const, boardIds:['b1']};
  assert.equal(moveInvitationDraft(empty, viewer, 'owner'), null, 'a saved Viewer stays a Viewer with its boards');
  assert.equal(moveInvitationDraft(viewer, {...empty, batch:{}}, 'owner'), null);
  assert.equal(moveInvitationDraft(viewer, {...empty, operation:{action:'revoke',id:'i',email:'x@example.com'}}, 'owner'), null);
  assert.equal(moveInvitationDraft(empty, empty, 'owner'), null, 'nothing typed, nothing moved');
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
test('history names two boards, and tells a manager only about boards they can open',()=>{
  const boards = ['Test board','Design','Launch','Ads'].map(name => ({ id: name, name }));
  assert.equal(invitedBoards({ boards: boards.slice(0, 2) }, 'owner'), 'Test board, Design');
  assert.equal(invitedBoards({ boards }, 'manager'), 'Test board, Design +2 more');
  assert.equal(invitedBoards({}, 'owner'), 'No boards');
  assert.equal(invitedBoards({ boards: [] }, 'manager'), 'No boards you can open');
});
test('an archived or lost project is never swapped for the first one',()=>{
  const origin = { id: 'a', name: 'First', role: 'owner' as const };
  const chosen = { id: 'b', name: 'Second', role: 'manager' as const };
  const target = (list: Parameters<typeof invitationTarget>[0], selected = 'b') => invitationTarget(list, selected, origin);
  assert.deepEqual(target([origin, chosen]), { projectId: 'b', projectName: 'Second', actorRole: 'manager', archived: false });
  assert.deepEqual(target([origin, { ...chosen, isArchived: true }]), { projectId: 'b', projectName: 'Second', actorRole: 'manager', archived: true });
  assert.deepEqual(target([origin]), { projectId: 'b', projectName: 'this project', actorRole: 'viewer', archived: false }, 'no longer allowed to invite there');
  assert.equal(target([origin], '').projectId, 'a');
  assert.equal(invitationTarget([], '', { ...origin, isArchived: true }).archived, true);
});
