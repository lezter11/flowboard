'use client';

import { ROLE_META } from '@/lib/roles';
import { AddToCard } from './card-additions';
import { Avatar } from '@/components/ui/avatar';
import { Icon } from '@/components/ui/icon';
import { ErrorNote } from '@/components/ui/error-note';
import { LoadingRows } from '@/components/ui/loading-rows';
import { formatPersonName } from '@/lib/person-name';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { Card, PersonDisplay } from '@flowboard/contracts';
import { request } from '@/lib/api';

export const approvalLabels = { pending: 'Awaiting approval', approved: 'Approved', changes: 'Changes requested' };

export function CardApproval({ card, actorId, editable, saved, names }: {
  card: Card; names: Map<string, PersonDisplay>; actorId: string; editable: boolean; saved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, select] = useState('');
  const [trimmed, setTrimmed] = useState('');
  // The server drops the approval when the card's content changes. Remember it, so that is said and easy to ask again.
  const [last, setLast] = useState(card.approval);
  if (card.approval && card.approval !== last) setLast(card.approval);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const close = () => {
    setOpen(false);
    setFilter('');
    setTrimmed('');
    select('');
    requestAnimationFrame(() => trigger.current?.focus());
  };
  useEffect(() => {
    if (open) search.current?.focus();
  }, [open]);
  useEffect(() => {
    const timer = window.setTimeout(() => setTrimmed(filter.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [filter]);
  const path = '/api/v1/cards/' + encodeURIComponent(card.id);
  const people = useQuery({
    retry: false,
    queryKey: ['approvers', actorId, card.id, trimmed],
    enabled: open && editable && trimmed === filter.trim(),
    queryFn: async () => (await request<{ data: { id: string; name: string; nameSuffix?: number }[] }>(
      path + '/approvers' + (trimmed ? '?q=' + encodeURIComponent(trimmed) : ''),
    )).data,
  });
  const submit = useMutation({
    mutationFn: (choice: { action: 'request'; approverId: string } | { action: 'approved' | 'changes' }) =>
      request(path + '/approval', { method: 'POST', body: JSON.stringify({ ...choice, expectedVersion: card.version }) }),
    onSuccess: () => { close(); saved(); },
    onError: () => saved(),
  });
  const review = card.approval?.status === 'pending' && card.approval.approverId === actorId;
  if (card.approval === undefined || (!card.approval && !editable)) return null;
  const approval = card.approval;
  const cancelled = approval ? null : last;
  const reviewer = approval ?? cancelled;
  const askAgain = editable && !open && reviewer && reviewer.approverId !== actorId && (cancelled || reviewer.status === 'changes');
  const busy = submit.isPending;
  const waiting = trimmed !== filter.trim() || people.isFetching;
  const approver = reviewer && names.get(reviewer.approverId);
  const previous = people.data?.find(person => person.id === reviewer?.approverId);
  const name = formatPersonName(approver ?? (previous && { displayName: previous.name, nameSuffix: previous.nameSuffix }), 'Reviewer');
  const candidates = people.data?.filter(person => person.id !== actorId) ?? [];
  const selectedPerson = candidates.find(person => person.id === selected);
  const show = () => { submit.reset(); setOpen(true); };

  if (!reviewer && !open) return <AddToCard action="Approval">
    <button className="btn sm" type="button" ref={trigger} onClick={show}><Icon name="shield" />Approval</button>
  </AddToCard>;

  return <section className="detail-section card-approval" aria-labelledby="approvalHeading">
    <div className="section-head">
      <h2 id="approvalHeading">Approval</h2>
      {reviewer && editable && !open && <div className="section-actions">
        <button className="btn sm" ref={trigger} type="button" disabled={busy} onClick={show}>Change reviewer</button>
      </div>}
    </div>
    {approval && <div className="approval-status" role="status">
      <Avatar id={approval.approverId} name={name} avatarUrl={approver?.avatarUrl} />
      <strong>{name}</strong>
      <span data-status={approval.status}>{approvalLabels[approval.status]}</span>
    </div>}
    {cancelled && <p className="approval-note" role="status">The card changed, so the approval from {name} was cancelled.</p>}
    {approval && editable && !open && approval.status !== 'changes' &&
      <p className="approval-note">Changing the title, description, priority, due date or links cancels this approval.</p>}
    {askAgain && <div className="approval-actions">
      <button className="btn sm primary" type="button" disabled={busy}
        onClick={() => submit.mutate({ action: 'request', approverId: reviewer.approverId })}>{busy ? 'Sending…' : 'Ask again'}</button>
    </div>}
    {review && !open && <div className="approval-actions">
      <button className="btn primary sm" type="button" disabled={busy} onClick={() => submit.mutate({ action: 'approved' })}>Approve</button>
      <button className="btn sm" type="button" disabled={busy} onClick={() => submit.mutate({ action: 'changes' })}>Ask for changes</button>
    </div>}
    {open && editable && <div className="approval-picker" role="group" aria-label="Choose a reviewer" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }
    }}>
      <input ref={search} type="search" className="control assignee-search" aria-label="Search reviewers" placeholder="Search by name" maxLength={100}
        disabled={busy} value={filter} onChange={event => { setFilter(event.target.value); select(''); }} />
      <div className="assignee-results" role="radiogroup" aria-label="Reviewers" aria-busy={waiting}>
        {people.isError ? <ErrorNote text="Couldn’t load people."><button className="btn sm" type="button" disabled={waiting} onClick={() => void people.refetch()}>Try again</button></ErrorNote>
          : people.isPending || (waiting && !candidates.length) ? <LoadingRows label="Loading reviewers…" rows={3} />
          : !candidates.length ? <p className="menu-note" role="status">{trimmed ? 'No matching people.' : 'No one else can open this board yet.'}</p>
          : candidates.map(person => {
            const role = names.get(person.id)?.scopedRole;
            const label = formatPersonName({ displayName: person.name, nameSuffix: person.nameSuffix });
            return <label key={person.id} className={`assignee-option${selected === person.id ? ' is-selected' : ''}`}>
              <input type="radio" name="cardReviewer" checked={selected === person.id} disabled={busy || waiting} onChange={() => select(person.id)} />
              <Avatar id={person.id} name={label} avatarUrl={names.get(person.id)?.avatarUrl} />
              <span className="assignee-option-name">{label}</span>
              {role && <span className="hint">{ROLE_META[role].label}</span>}
            </label>;
          })}
      </div>
      <div className="approval-actions">
        <button className="btn sm ghost" type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="btn sm primary" type="button" disabled={busy || waiting || !selectedPerson || people.isError}
          onClick={() => submit.mutate({ action: 'request', approverId: selected })}>{busy ? 'Sending…' : 'Send request'}</button>
      </div>
    </div>}
    {submit.isError && <ErrorNote error={submit.error} focusOnMount />}
  </section>;
}
