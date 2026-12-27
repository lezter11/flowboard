import { MAX_PINNED_BOARDS, type Board, type LastLocation, type PinnedBoard, type SessionProjectSummary } from '@flowboard/contracts';
import { can, normalizeRole } from './roles.ts';

export type ManageItem = 'people' | 'import' | 'settings' | 'trash';
export interface SidebarAccess { createCard: boolean; createBoard: boolean; manage: ManageItem[] }

const NOTHING: SidebarAccess = { createCard: false, createBoard: false, manage: [] };

/** What the sidebar offers in one project. No project, no offers: a role held somewhere else never counts here. */
export function sidebarAccess(project: Pick<SessionProjectSummary, 'role' | 'isArchived'> | null, onArchivedBoard = false): SidebarAccess {
  if (!project) return NOTHING;
  const role = normalizeRole(project.role);
  return {
    createCard: can(role, 'edit') && !project.isArchived && !onArchivedBoard,
    createBoard: can(role, 'manageBoard') && !project.isArchived,
    manage: can(role, 'manageBoard') ? ['people', 'import', 'settings', 'trash'] : [],
  };
}

type Listed = Pick<Board, 'id' | 'isArchived'>;

/** The board a new card goes to when no board is on screen: the default board, else the last one opened, else the first open one. */
export function newCardBoard(boards: readonly Listed[], defaultBoardId: string | null, lastBoardId: string | null): string | null {
  const open = boards.filter((board) => !board.isArchived);
  const pick = (id: string | null) => (id && open.some((board) => board.id === id) ? id : null);
  return pick(defaultBoardId) ?? pick(lastBoardId) ?? open[0]?.id ?? null;
}

export const BOARD_LIST_CAP = 12;

/**
 * Boards for the sidebar: open ones, plus an archived one only while it is on screen. A long list shows the first twelve and
 * whatever is on screen, so Manage stays in reach; `hidden` is how many more "Show more" adds.
 */
export function sidebarBoards<T extends Listed>(boards: readonly T[], onScreen: readonly string[], expanded: boolean): { shown: T[]; hidden: number } {
  const listed = boards.filter((board) => !board.isArchived || onScreen.includes(board.id));
  if (listed.length <= BOARD_LIST_CAP + 2) return { shown: listed, hidden: 0 };
  const short = listed.filter((board, index) => index < BOARD_LIST_CAP || onScreen.includes(board.id));
  return { shown: expanded ? listed : short, hidden: listed.length - short.length };
}

/** Open cards assigned to this person, or null when the server's list was cut off before reaching them. */
export function openTaskCount(assignees: readonly { userId: string; openCount: number }[] | undefined, actorId: string, listCap = 50): number | null {
  if (!assignees) return null;
  const mine = assignees.find((person) => person.userId === actorId);
  return mine ? mine.openCount : assignees.length < listCap ? 0 : null;
}

export function progressSummary(cards: { active: number; byCategory: { done: number }; overdue: number } | undefined, readableBoards: number) {
  if (!cards || !readableBoards || !cards.active) return null;
  const done = cards.byCategory.done;
  return { done, total: cards.active, overdue: cards.overdue, percent: Math.round((done / cards.active) * 100) };
}

export function projectExpanded(closed: boolean | undefined, current: boolean, compact: boolean) {
  return compact ? current : !(closed ?? !current);
}

export function projectDestination(projectId: string, boards: readonly Listed[] | null, last: string | null, preferred: string | null) {
  // Unknown is different from empty. Let the destination tab check access and choose the board.
  const overview = '/project?id=' + encodeURIComponent(projectId);
  if (!boards) return overview + '&openBoard=1';
  const id = newCardBoard(boards, last, preferred);
  return id ? '/board?id=' + encodeURIComponent(id) : overview;
}

export const lastBoardKey = (actorId: string, projectId: string) => `flowboard.last-board.${actorId}.${projectId}`;

export function readLastBoard(actorId: string, projectId: string, last?: LastLocation | null, storage?: Pick<Storage, 'getItem'>) {
  try {
    const saved = (storage ?? localStorage).getItem(lastBoardKey(actorId, projectId));
    if (saved) return saved;
  } catch { /* Storage can be disabled. */ }
  return last?.projectId === projectId ? last.boardId : null;
}

export function newBoardDialogTitle(projectName?: string | null): string {
  const name = projectName?.trim();
  return name ? `New board in ${name}` : 'New board';
}

export function allProjectsLabel(more: number): string {
  return more > 0 ? `All projects, ${more} more` : 'All projects';
}

/** A newer session or project list may withdraw access before the next pin refresh. */
export function visiblePins(
  pins: readonly PinnedBoard[],
  projects: readonly Pick<SessionProjectSummary, 'id' | 'isArchived'>[],
  loadedProjectId: string | null,
  boards: readonly Pick<Board, 'id' | 'isArchived'>[],
): PinnedBoard[] {
  return pins.filter(pin =>
    projects.some(project => project.id === pin.projectId && !project.isArchived)
    && (pin.projectId !== loadedProjectId || boards.some(board => board.id === pin.boardId && !board.isArchived)),
  );
}

export function isBoardPinned(pins: readonly Pick<PinnedBoard, 'boardId'>[], boardId: string): boolean {
  return pins.some((pin) => pin.boardId === boardId);
}

export interface PinActionState {
  visible: boolean;
  disabled: boolean;
  label: 'Pin board' | 'Unpin board';
  hint?: string;
}

export function pinActionState(opts: {
  available: boolean;
  pinned: boolean;
  count: number;
  isArchived?: boolean;
  limit?: number;
}): PinActionState {
  const limit = opts.limit ?? MAX_PINNED_BOARDS;
  if (!opts.available) {
    return {
      visible: true,
      disabled: true,
      label: opts.pinned ? 'Unpin board' : 'Pin board',
      hint: 'Coming soon',
    };
  }
  if (opts.pinned) {
    return { visible: true, disabled: false, label: 'Unpin board' };
  }
  if (opts.isArchived) {
    return { visible: true, disabled: true, label: 'Pin board', hint: 'Archived' };
  }
  if (opts.count >= limit) {
    return { visible: true, disabled: true, label: 'Pin board', hint: `Limit of ${limit} reached` };
  }
  return { visible: true, disabled: false, label: 'Pin board' };
}
