'use client';

import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from 'lucide-react';
import type { PullRequestState } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { PULL_REQUEST_LABEL } from '@/lib/github';
import { usePollKeys } from '@/components/polling';
import { Icon } from '@/components/ui/icon';

const ICONS: Record<PullRequestState, LucideIcon> = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed };

/** GitHub pull requests that name this card. An extra: no pull requests, or no answer, shows nothing. */
export function CardPullRequests({ cardId, actorId }: { cardId: string; actorId: string }) {
  const id = useId();
  const queryKey = ['card-pull-requests', cardId, actorId] as const;
  const query = useQuery({ queryKey, queryFn: ({ signal }) => api.listCardPullRequests(cardId, signal), enabled: !!actorId, retry: false });
  usePollKeys([queryKey], !!actorId);
  // A refused refresh also hides what was read earlier.
  if (query.isError || !query.data?.length) return null;
  return (
    <section className="detail-section card-pulls" aria-labelledby={`${id}-heading`}>
      <div className="section-head"><h2 id={`${id}-heading`}>Pull requests</h2></div>
      <ul className="document-link-list">
        {query.data.map((pr) => {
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
