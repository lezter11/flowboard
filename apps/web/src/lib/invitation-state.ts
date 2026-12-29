import type { CreateInvitationInput, Invitation } from '@flowboard/contracts';
import type { Role } from './roles.ts';
import { createRetainedCommand } from './retained-command.ts';
import { setUnsaved } from './unsaved.ts';

export type InvitationOperation = { action: 'create'; input: CreateInvitationInput } | { action: 'resend' | 'revoke'; id: string; email: string };
export const invitationDeliveryText = (delivery: Invitation['delivery']) => ({ pending: 'Email queued', retrying: 'Email delivery retrying', delivered: 'Email delivered', failed: 'Email delivery failed', unknown: 'Email delivery unknown' }[delivery?.status ?? 'unknown']);
export function invitationActions(role: Role, invitation: Invitation, archived = false, now = Date.now()) {
  const permitted = !archived && (role === 'owner' || (role === 'manager' && invitation.role !== 'manager'));
  const expired = invitation.status === 'expired' || new Date(invitation.expiresAt).getTime() <= now;
  const pending = invitation.status === 'pending' && !expired;
  return { resend: permitted && pending, retryDelivery: permitted && pending && invitation.delivery?.canRetry === true, revoke: permitted && pending, createNew: permitted && (expired || invitation.status === 'revoked') };
}

export function invitationSelection(available: { id: string }[], chosen?: string[], currentBoard?: string) {
  const ids = new Set(available.map(board => board.id));
  if (chosen) return chosen.filter(id => ids.has(id));
  if (currentBoard && ids.has(currentBoard)) return [currentBoard];
  return available.length === 1 ? [available[0]!.id] : [];
}

type Target = { id: string; name: string; role: Role; isArchived?: boolean | undefined };

/**
 * The project the invitation is for. It stays the chosen one even if that project is archived or taken away
 * meanwhile: going back to the first project could send an invitation to the wrong place.
 */
export function invitationTarget(accessible: Target[], selected: string, origin: Target) {
  const projectId = selected || origin.id;
  const project = accessible.find(item => item.id === projectId) ??
    (projectId === origin.id ? origin : { name: 'this project', role: 'viewer' as const, isArchived: false });
  return { projectId, projectName: project.name, actorRole: project.role,
    archived: !!project.isArchived || (projectId === origin.id && !!origin.isArchived) };
}

/** "Test board, Design +2 more". The server leaves out boards this person cannot open. */
export function invitedBoards({ boards = [] }: Pick<Invitation, 'boards'>, role: Role) {
  if (!boards.length) return role === 'owner' ? 'No boards' : 'No boards you can open';
  const named = boards.slice(0, 2).map(board => board.name).join(', ');
  return boards.length > 2 ? `${named} +${boards.length - 2} more` : named;
}

type Draft = { boardIds?: string[] | undefined; email: string; role: CreateInvitationInput['role']; operation: InvitationOperation | null; batch?: unknown };

/** Moves typed addresses to another project. Anything already started there keeps its own role and boards. */
export function moveInvitationDraft(from: Draft, to: Draft, nextRole: Role): Pick<Draft, 'email' | 'role' | 'boardIds'> | null {
  if (!from.email || to.email || to.operation || to.batch) return null;
  return { email: from.email, role: from.role === 'manager' && nextRole !== 'owner' ? 'member' : from.role, boardIds: undefined };
}

/** Drafts and unresolved operation identity live only in this tab, scoped to its original actor and project. Tokens are excluded. */
export function createInvitationSessions() {
  const sessions = new Map<string, ReturnType<typeof makeSession>>();
  function makeSession(key: string) {
    type Batch = { boardIds: string[]; role: 'member'|'manager'|'viewer'; rows: import('./group-actions.ts').InviteResult[]; running: boolean };

    let draft: { boardIds?: string[] | undefined; email: string; role: 'manager'|'member'|'viewer'; operation: InvitationOperation|null; batch?: Batch | null } = {email:'',role:'member',operation:null};
    const listeners = new Set<() => void>();
    const command = createRetainedCommand<InvitationOperation>();
    return { command, get:()=>draft, subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
      update(patch: Partial<typeof draft>) {
        draft = {...draft,...structuredClone(patch)};
        setUnsaved(key, !!draft.email || draft.operation !== null || !!draft.batch?.rows.some(row => row.retry));
        listeners.forEach((listener)=>listener());
      },
    };
  }
  const keyFor = (actorId:string, projectId:string) => `invitations:${JSON.stringify([actorId,projectId])}`;
  return {
    hasDraft(actorId:string, projectId:string) {
      const saved = sessions.get(keyFor(actorId, projectId))?.get();
      return !!(saved?.email || saved?.operation || saved?.batch);
    },
    forProject(actorId:string,projectId:string) {
      const key = keyFor(actorId, projectId);
      let session = sessions.get(key);
      if (!session) {
        session = makeSession(key);
        sessions.set(key, session);
      }
      return session;
    },
  };
}
export const invitationSessions = createInvitationSessions();
