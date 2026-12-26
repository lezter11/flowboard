import type { GuideId, GuidesResponse } from '@flowboard/contracts';

export type Outcome = 'completed' | 'skipped' | 'dismissed';
const memory = new Map<string, Outcome>();

function key(actor: string, id: GuideId) {
  return 'flowboard.guide.' + encodeURIComponent(actor) + ':' + id;
}

export function remembered(actor: string, id: GuideId) {
  const name = key(actor, id);
  try {
    const value = localStorage.getItem(name);
    if (value === 'completed' || value === 'skipped' || value === 'dismissed') return value;
  } catch { /* Private browsing can disable storage. */ }
  return memory.get(name);
}

export function remember(actor: string, id: GuideId, outcome: Outcome) {
  const name = key(actor, id);
  memory.set(name, outcome);
  try { localStorage.setItem(name, outcome); } catch { /* Keep the tab copy. */ }
}

export function chooseGuide(actor: string, response: GuidesResponse) {
  const { eligible, seen } = response;
  return seen.includes(eligible) || remembered(actor, eligible) ? null : eligible;
}

export function allowedStep(step: { editOnly?: boolean; manageOnly?: boolean }, edit: boolean, manage: boolean) {
  return (!step.editOnly || edit) && (!step.manageOnly || manage);
}

export function placeGuide(width: number, height: number, box: {width:number; height:number},
  target?: {top:number; bottom:number; left:number; right:number}) {
  const right = width - box.width - 12;
  const bottom = height - box.height - 12;
  if (!target) return { left: right, top: bottom };
  const left = Math.max(12, Math.min(right, target.left));
  if (target.bottom + 14 <= bottom) return { left, top: target.bottom + 14 };
  if (target.top >= box.height + 26) return { left, top: target.top - box.height - 14 };
  const top = Math.max(12, Math.min(bottom, target.top));
  if (target.right + 14 <= right) return { top, left: target.right + 14 };
  if (target.left >= box.width + 26) return { top, left: target.left - box.width - 14 };
  return null;
}

export function guideAction(index: number, count: number) {
  if (index < 0) return 'Start';
  return index === count - 1 ? 'Finish' : 'Next';
}

export function retireStep<T>(steps: readonly T[], index: number) {
  // Several phone instructions can point to the same navigation button.
  const remaining = steps.filter((_, position) => position !== index);
  return { remaining, outcome: index >= remaining.length ? 'skipped' as const : null };
}

export function setupTarget(id: string, target: string, board: boolean, project: boolean) {
  if (id !== 'welcome') return true;
  if (target === 'create-project') return !project;
  if (target === 'create-board') return project && !board;
  return board || target === 'search' || target === 'inbox' || (project && target === 'overview');
}

export function hasUsableBoard(loaded: boolean, boards: readonly { isArchived: boolean }[]) {
  return loaded && boards.some(board => !board.isArchived);
}

export function restoreGuideFocus(panel: Pick<Node, 'contains'> | null, focused: Element | null, restore: () => void) {
  if (panel?.contains(focused)) restore();
}

export function continuation(target: string | undefined, project: boolean, board: boolean, setup = target) {
  if (setup === 'create-project' && project) return board ? 'boards' : 'create-board';
  if (setup === 'create-board' && board) return 'boards';
  return target;
}

export function guideHidden(path: string) {
  return path === '/' || path === '/add-card';
}

export function preparationState(paused: boolean, resume: boolean, attempts: number) {
  if (paused || resume) return 'continue';
  return attempts > 33 ? 'expired' : 'search';
}

export function waitingForBoard(target: string | undefined, path: string, board: boolean, ready: boolean) {
  if (!board || !target) return false;
  if (path === '/board') return !ready;
  return ['boards', 'new-card', 'card', 'move', 'filter', 'layout', 'view'].includes(target);
}
