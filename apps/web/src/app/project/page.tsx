'use client';

import '../desktop-pages.css';
import { EmptyState } from '@/components/ui/empty-state';
import { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { LoadingRows } from '@/components/ui/loading-rows';
import { useProjectBoards } from '@/lib/portfolio';
import { useSession } from '@/lib/session';
import { projectDestination, readLastBoard } from '@/lib/sidebar-items';
import { ProjectView } from './project-view';

// Resolve an uncached link in the tab that followed it. Leaving the page abandons the lookup.
function OpenBoard({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { state } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const project = session?.accessibleProjects.find(item => item.id === projectId);
  const list = useProjectBoards(project ? projectId : null);
  useEffect(() => {
    if (!session || list.isFetching) return;
    const last = readLastBoard(session.actor.id, projectId, session.lastLocation);
    const boards = project && list.isSuccess && !list.isPaused ? list.data : [];
    // The link already guarded unsaved drafts. Finish that navigation without a second prompt.
    router.replace(projectDestination(projectId, boards, last, project?.defaultBoardId ?? null));
  }, [router, session, project, projectId, list.isFetching, list.isPaused, list.isSuccess, list.data]);
  return <LoadingRows label="Opening board…" />;
}

function Inner() {
  const params = useSearchParams();
  const id = params.get('id');
  if (!id) return <EmptyState>No project selected.</EmptyState>;
  if (params.get('openBoard') === '1') return <OpenBoard projectId={id} />;
  return <ProjectView projectId={id} />;
}

export default function ProjectPage() {
  return <Suspense fallback={<LoadingRows label="Loading project..." rows={3} />}><Inner /></Suspense>;
}
