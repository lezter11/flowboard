'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useSearchParams } from 'next/navigation';
import type { Board } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { readPortfolioBoards } from './portfolio-state';
import { boardQueryOptions } from '@/lib/queries';
import { normalizeRole, type Role } from '@/lib/roles';
import { useSession } from '@/lib/session';
import { usePollKeys } from '@/components/polling';
import { forgetProject, readRememberedProject, rememberProject, sidebarProject, type RouteProject } from './remembered-project';

const NAMES_PROJECT = ['/people', '/my-tasks', '/activity', '/trash', '/settings', '/import'];

/**
 * The project the shell is about. `routeProject` is the one the page itself belongs to (board -> its project, /project?id=, ?project=).
 * `project` also covers pages that belong to none, such as Inbox: there it is the last project opened, checked against the session's list.
 * `role` is the role held in `project` and null without one, so a role from another project never decides what is shown.
 */
export function useActiveProject() {
  const client = useQueryClient();
  const pathname = usePathname();
  const params = useSearchParams();
  const { state } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const actorId = session?.actor.id ?? '';
  const projects = session?.accessibleProjects ?? [];
  const boardId = pathname === '/board' ? params.get('id') : pathname === '/settings' || pathname === '/add-card' ? params.get('board') : null;
  const board = useQuery({ ...boardQueryOptions(boardId), enabled: !!boardId && !!session });
  const remembered = actorId ? readRememberedProject(actorId) : null;

  const onBoard = pathname === '/board' || pathname === '/add-card';
  let route: RouteProject = { kind: 'none' };
  if (onBoard && boardId) {
    // While a board loads, its project is known already if the remembered project lists that board.
    const listed = remembered ? client.getQueryData<Board[]>(['boards', remembered])?.some((item) => item.id === boardId) : false;
    const id = board.data?.board.projectId ?? (listed && !board.isError ? remembered : null);
    route = id ? { kind: 'named', projectId: id } : { kind: 'unknown' };
  } else {
    const id = pathname === '/project' ? params.get('id') : NAMES_PROJECT.includes(pathname) ? params.get('project') ?? board.data?.board.projectId : null;
    if (id) route = { kind: 'named', projectId: id };
  }
  const routeProject = route.kind === 'named' ? projects.find((p) => p.id === (route as { projectId: string }).projectId) ?? null : null;
  const project = sidebarProject(route, projects, remembered, session?.lastLocation?.projectId ?? null);
  const projectId = project?.id ?? null;

  const routeProjectId = routeProject?.id ?? null;
  useEffect(() => { if (actorId && routeProjectId) rememberProject(actorId, routeProjectId); }, [actorId, routeProjectId]);
  useEffect(() => { if (state.status === 'signedOut') forgetProject(); }, [state.status]);

  const boards = useQuery({
    queryKey: ['boards', projectId],
    queryFn: () => readPortfolioBoards(client, projectId!, () => api.listProjectBoards(projectId!)),
    enabled: !!projectId && !!session,
  });
  usePollKeys([['boards', projectId]], !!projectId && !!session);
  const role: Role | null = project ? normalizeRole(project.role) : null;
  return { projectId, project, routeProject, role, boardId, boards: boards.data ?? [], boardsLoaded: boards.isSuccess, board: board.data ?? null, projects };
}
