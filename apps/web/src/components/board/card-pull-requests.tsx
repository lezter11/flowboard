'use client';

import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from 'lucide-react';
import type { PullRequestState } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { PULL_REQUEST_LABEL } from '@/lib/github';
import { usePollKeys } from '@/components/polling';
import { Icon } from '@/components/ui/icon';

const ICONS: Record<PullRequestState, LucideIcon> = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed };

export function PullRequestChip({ state, count }: { state: PullRequestState; count: number }) {
  const Glyph = ICONS[state];
  return <span className="pull-state card-pull-chip" data-state={state}>
    <Glyph className="icon" aria-hidden="true" />
    <span className="sr-only">{count === 1 ? 'Pull request' : 'Latest pull request'} </span>
    {PULL_REQUEST_LABEL[state]}{count > 1 && <> · {count}<span className="sr-only"> pull requests total</span></>}
  </span>;
}

export function CardPullRequests({ cardId, actorId, cardKey, undo }: { undo?: ((move: NonNullable<import('@flowboard/contracts').PrList['undoMove']>) => Promise<void>) | undefined; cardKey?: string; cardId: string; actorId: string }) {
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const id = useId();
  const queryKey = ['card-pull-requests', cardId, actorId] as const;
  const query = useQuery({ queryKey, queryFn: ({ signal }) => api.listCardPullRequests(cardId, signal), enabled: !!actorId, retry: false });
  usePollKeys([queryKey], !!actorId);
  // A refused refresh also hides what was read earlier.
  if (query.isError) return <div className="note warn card-pull-error">
    <span role="alert">Couldn’t load pull requests.</span>
    <button type="button" className="btn" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</button>
  </div>;
  const move = query.data?.undoMove;
  if (!query.data?.data.length && !move) return query.data?.connected && cardKey
    ? <p className="field-help">Add {cardKey} to a pull request title to link it here.</p>
    : null;
  return (
    <section className="detail-section card-pulls" aria-labelledby={`${id}-heading`}>
      <div className="section-head"><h2 id={`${id}-heading`}>Pull requests</h2></div>
      {move && <div className="card-pull-moved" role="status"><span>Moved by pull request #{move.number}</span>{undo && <button type="button" className="btn sm" disabled={busy} onClick={async () => {
        setBusy(true);
        setFailed(false);
        try { await undo(move); } catch { setFailed(true); }
        finally { await query.refetch(); setBusy(false); }
      }}>Undo</button>}</div>}
      {failed && <p role="alert">Couldn’t undo the move. The card or its original position may have changed. Refresh and move the card manually.</p>}
      <ul className="document-link-list">
        {query.data?.data.map((pr) => {
          const Glyph = ICONS[pr.state];
          return <li key={pr.id} className="document-link-row">
            <a className="document-link" href={pr.url} target="_blank" rel="noopener noreferrer" aria-label={`${pr.title}, pull request ${pr.number} in ${pr.repository}, ${PULL_REQUEST_LABEL[pr.state]} (opens in a new tab)`}>
              <span className="document-link-icon pull-icon" data-state={pr.state}><Glyph className="icon" aria-hidden="true" /></span>
              <span className="document-link-copy"><strong>{pr.title}</strong><span>#{pr.number} · {pr.repository}</span></span>
              <span className="pull-state" data-state={pr.state}>{PULL_REQUEST_LABEL[pr.state]}</span>
              <Icon name="external" className="document-link-external" />
            </a>
          </li>;
        })}
      </ul>
    </section>
  );
}
