import { checkInvitationEmail } from './invite-email.ts';

export type InviteResult = { email: string; key: string; status: string; retry: boolean };

export function invitationRows(text: string): InviteResult[] {
  const seen = new Set<string>();
  const addresses = text.split(/[,;\n\r\t]+/).map(part => part.trim()).filter(Boolean);
  return addresses.map(raw => {
    const checked = checkInvitationEmail(raw);
    const email = checked.ok ? checked.value : raw;
    const duplicate = seen.has(email);
    seen.add(email);
    const retry = checked.ok && !duplicate;
    return { email, key: crypto.randomUUID(), retry, status: !checked.ok ? checked.message : duplicate ? 'Duplicate' : 'Waiting' };
  });
}

function inviteErrorOutcome(error: unknown): { status: string; retry: boolean; stop: boolean } {
  const err = error as { status?: number; code?: string; details?: Record<string, unknown> } | null;
  const httpStatus = err?.status;
  const code = err?.code;
  if (!httpStatus || httpStatus >= 500) return { status: 'Could not confirm. Try again.', retry: true, stop: true };
  if (httpStatus === 429) return { status: 'Limit reached. Try again later.', retry: true, stop: true };
  if (httpStatus === 401) return { status: 'Sign in again to continue.', retry: true, stop: true };
  if (httpStatus === 403) return { status: 'Access denied.', retry: false, stop: true };
  if (httpStatus === 400 || httpStatus === 422) {
    if (code === 'ALREADY_MEMBER') return { status: 'Already in this project.', retry: false, stop: false };
    if (code === 'INVITATION_ALREADY_EXISTS') return { status: 'Already has a pending invitation.', retry: false, stop: false };
    if (code === 'INVALID_EMAIL_FORMAT') return { status: 'Check this email address.', retry: false, stop: false };
    return { status: 'Not sent. Check this address and try again.', retry: false, stop: false };
  }
  if (httpStatus === 409) {
    if (code === 'QUOTA_EXCEEDED') {
      const scope = err?.details?.['scope'];
      const status = scope === 'members' ? 'This project is full.' :
        scope === 'pending_invitations' ? 'Pending invitation limit reached.' : 'Project limit reached.';
      return { status, retry: false, stop: true };
    }
    if (code === 'READ_ONLY_CONTEXT') return { status: 'This project is archived.', retry: false, stop: true };
    if (code === 'INVITATION_BOARDS_UNAVAILABLE') return { status: 'Boards can’t be added to invitations yet.', retry: false, stop: true };
    if (code === 'NAME_REQUIRED') return { status: 'Add your name in Settings first.', retry: false, stop: true };
    if (code === 'IDEMPOTENCY_CONFLICT') return { status: 'This request was already used for a different invitation.', retry: false, stop: false };
    return { status: 'Check existing members and invitations.', retry: false, stop: false };
  }
  if (httpStatus === 404) return { status: 'Not sent. A board or the project is no longer available.', retry: false, stop: true };
  return { status: 'Could not send this invitation.', retry: false, stop: false };
}

export async function inviteRows(rows: InviteResult[], send: (email: string, key: string) => Promise<unknown>,
  report: (rows: InviteResult[]) => void, canContinue: () => boolean) {
  const results = rows.slice();
  for (const [index, row] of rows.entries()) {
    if (!row.retry) continue;
    if (!canContinue()) break;
    try {
      await send(row.email, row.key);
      results[index] = { ...row, retry: false, status: 'Invitation created' };
    } catch (error) {
      const outcome = inviteErrorOutcome(error);
      results[index] = { ...row, retry: outcome.retry, status: outcome.status };
      if (outcome.stop) break;
    }
    report(results.slice());
  }
  report(results);
}

/** The server increments a board revision only on a changed grant. A conflict stops the batch. */
export async function grantPeople(userIds: string[], revision: string | number,
  grant: (userId: string, expected: string) => Promise<boolean>, done: (userId: string) => void) {
  let current = BigInt(revision);
  for (const id of new Set(userIds)) {
    if (await grant(id, current.toString())) current += BigInt(1);
    done(id);
  }
}

// The configured project maximum is 1,000 seats, plus the workspace owner.
// Board access is one revision. Mixing revisions could show an incorrect checkbox.
export async function allBoardGrants<T extends {grants: {userId:string}[]; accessRevision: string | number; nextCursor: string | null}>(
  load: (after: string | null) => Promise<T>,
) {
  const result = await load(null);
  for (let pages = 1; result.nextCursor; pages++) {
    if (pages >= 11) throw new Error('Board access changed. Reload the list.');
    const next = await load(result.nextCursor);
    if (next.accessRevision !== result.accessRevision || !next.grants.length) throw new Error('Board access changed. Reload the list.');
    result.grants.push(...next.grants);
    result.nextCursor = next.nextCursor;
  }
  return result;
}

export async function allPeople<T extends {data: {id:string}[]; nextCursor: string | null}>(
  load: (cursor: string | null) => Promise<T>,
) {
  const result = await load(null);
  const seen = new Set(result.data.map(person => person.id));
  for (let pages = 1; result.nextCursor; pages++) {
    if (pages >= 11) throw new Error('People changed. Reload the list.');
    const next = await load(result.nextCursor);
    for (const person of next.data) {
      if (!seen.has(person.id)) result.data.push(person);
      seen.add(person.id);
    }
    result.nextCursor = next.nextCursor;
  }
  return result;
}
