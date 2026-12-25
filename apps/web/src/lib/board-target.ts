import type { Board } from '@flowboard/contracts';

/** Where "open this project's board" goes: default board, else the last board used here, else the only one, else the project page. */
export function boardTarget(projectId: string | null, defaultBoardId: string | null, lastBoardId: string | null, boards: Board[] | null): string {
  if (!projectId) return '/projects';
  const open = (boards ?? []).filter((board) => !board.isArchived);
  const pick = (id: string | null) => (id && open.some((board) => board.id === id) ? id : null);
  const id = pick(defaultBoardId) ?? pick(lastBoardId) ?? (open.length === 1 ? open[0]!.id : null);
  return id ? `/board?id=${encodeURIComponent(id)}` : `/project?id=${encodeURIComponent(projectId)}`;
}
