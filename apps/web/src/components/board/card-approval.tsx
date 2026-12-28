'use client';

import { describeError } from '@/lib/errors';
import { formatPersonName } from '@/lib/person-name';
import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { Card } from '@flowboard/contracts';
import { request } from '@/lib/api';

export const approvalLabels = { pending: 'Awaiting approval', approved: 'Approved', changes: 'Changes requested' };

export function CardApproval({ card, actorId, editable, saved }: {
  card: Card; actorId: string; editable: boolean; saved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const trimmed = filter.trim();
  const path = '/api/v1/cards/' + encodeURIComponent(card.id);
  const people = useQuery({
    queryKey: ['approvers', actorId, card.id, trimmed],
    enabled: open && editable,
    queryFn: async () => (await request<{ data: { id: string; name: string; nameSuffix?: number }[] }>(
      path + '/approvers' + (trimmed ? '?q=' + encodeURIComponent(trimmed) : ''),
    )).data,
  });
  const submit = useMutation({
    mutationFn: (choice: { action: 'request'; approverId: string } | { action: 'approved' | 'changes' }) =>
      request(path + '/approval', { method: 'POST', body: JSON.stringify({ ...choice, expectedVersion: card.version }) }),
    onSuccess: () => { setOpen(false); saved(); },
    onError: () => saved(),
  });
  const review = card.approval?.status === 'pending' && card.approval.approverId === actorId;
  if (card.approval === undefined || (!card.approval && !editable)) return null;
  return <div className="card-approval" aria-live="polite">
    {card.approval && <span>{approvalLabels[card.approval.status]}</span>}
    {review && <>
      <button type="button" disabled={submit.isPending} onClick={() => submit.mutate({ action: 'approved' })}>Approve</button>
      <button type="button" disabled={submit.isPending} onClick={() => submit.mutate({ action: 'changes' })}>Ask for changes</button>
    </>}
    {editable && <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{card.approval?.status === 'pending' ? 'Replace approval request' : 'Ask for approval'}</summary>
      {open && <>
        <input type="search" aria-label="Filter people" placeholder="Filter people" maxLength={100} value={filter} onChange={e => setFilter(e.target.value)} />
        {people.isError ? <p>Reopen the card to load people.</p> : people.isPending ? <p>Loading people…</p> :
        <form onSubmit={e => {
          e.preventDefault();
          e.stopPropagation();
          submit.mutate({ action: 'request', approverId: String(new FormData(e.currentTarget).get('person')) });
        }}>
          <select name="person" aria-label="Who should approve?" required defaultValue="">
            <option value="">Choose someone</option>
            {people.data.map(person => <option key={person.id} value={person.id}>{formatPersonName({ displayName: person.name, nameSuffix: person.nameSuffix ?? null })}</option>)}
          </select>
          <button disabled={submit.isPending}>Send request</button>
        </form>}
      </>}
    </details>}
    {submit.isError && <p role="alert">{describeError(submit.error)}</p>}
  </div>;
}
