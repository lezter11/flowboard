import type { CreateCardInput, UpdateCardInput, SessionData } from '@flowboard/contracts';
import { projectUsage } from './project-groups.ts';

export const practiceSteps = [
  'project', 'board', 'columns', 'card', 'assignee', 'priority', 'due', 'move',
  'invite', 'connections', 'import', 'inbox', 'tasks', 'activity', 'search', 'calendar', 'finish',
] as const;
export type PracticeStep = typeof practiceSteps[number] | '';
export interface Practice {
  step: PracticeStep;
  projectId: string;
  boardId: string;
  cardId: string;
  columnId: string;
  readOnly: boolean;
  assigned?: boolean;
  prioritized?: boolean;
  dated?: boolean;
  moved?: boolean;
}
export const inactive: Practice = { step: '', projectId: '', boardId: '', cardId: '', columnId: '', readOnly: false };

export function beginPractice(session: SessionData): Practice {
  const active = session.accessibleProjects.filter(p => !p.isArchived);
  const sample = session.accessibleProjects.find(p => p.role === 'owner' && p.isSample);
  if (sample) return { ...inactive, step: sample.isArchived ? 'finish' : 'board', projectId: sample.id };
  const readOnly = !!projectUsage(session)?.atCap || (active.length > 0 && active.every(p => p.role === 'member' || p.role === 'viewer'));
  const example = active.find(p => p.defaultBoardId) ?? active[0];
  return readOnly ? { ...inactive, readOnly, step: 'connections', projectId: example?.id ?? '', boardId: example?.defaultBoardId ?? '' }
    : { ...inactive, step: 'project' };
}

// The saved step is a navigation hint. Only the live session may identify a deletable project.
export function resumePractice(raw: string | null, session: SessionData): Practice {
  if (!raw) return inactive;
  try {
    const saved = JSON.parse(raw);
    if (!saved || !practiceSteps.includes(saved.step) || typeof saved.readOnly !== 'boolean' ||
        ![saved.projectId, saved.boardId, saved.cardId, saved.columnId].every(id => typeof id === 'string')) return inactive;
    if (saved.step === 'project') return beginPractice(session);
    if (!saved.readOnly && saved.projectId) {
      const project = session.accessibleProjects.find(p => p.id === saved.projectId && p.isSample && p.role === 'owner');
      if (!project) return inactive;
      if (project.isArchived) return { ...inactive, projectId: project.id, step: 'finish' };
    }
    return saved;
  } catch { return inactive; }
}

export function advance(p: Practice): Practice {
  if (!p.step || p.step === 'finish') return inactive;
  if (p.step === 'project' && !p.projectId) return { ...p, readOnly: true, step: 'connections' };
  const next = practiceSteps.slice(practiceSteps.indexOf(p.step) + 1).find(step => {
    if (step === 'board' || step === 'invite') return !!p.projectId && !p.readOnly;
    if (step === 'columns' || step === 'card' || step === 'import') return !!p.boardId && !p.readOnly;
    if (step === 'assignee') return !!p.cardId && !p.assigned;
    if (step === 'priority') return !!p.cardId && !p.prioritized;
    if (step === 'due') return !!p.cardId && !p.dated;
    if (step === 'move') return !!p.cardId && !p.moved;
    return true;
  });
  return { ...p, step: next ?? 'finish' };
}

export type PracticeAction =
  | { type: 'project'; projectId: string }
  | { type: 'board'; projectId: string; boardId: string }
  | { type: 'columns'; boardId: string }
  | { type: 'card'; boardId: string; cardId: string; fields: CreateCardInput }
  | { type: 'update'; cardId: string; fields: UpdateCardInput }
  | { type: 'move'; cardId: string; columnId: string }
  | { type: 'invite'; projectId: string }
  | { type: 'import'; boardId: string }
  | { type: 'connections' | 'search' };

export function recordPractice(p: Practice, action: PracticeAction): Practice {
  if (action.type === 'project' && p.step === 'project') return advance({ ...p, projectId: action.projectId });
  if (action.type === 'board' && p.step === 'board' && p.projectId === action.projectId) return advance({ ...p, boardId: action.boardId });
  if ((action.type === 'columns' || action.type === 'import') && p.step === action.type && p.boardId === action.boardId) return advance(p);
  if (action.type === 'invite' && p.step === 'invite' && p.projectId === action.projectId) return advance(p);
  if ((action.type === 'connections' || action.type === 'search') && p.step === action.type) return advance(p);

  // A single Save can complete several fields in any order. Only follow the card made in this run.
  if (action.type === 'card' || action.type === 'update') {
    const creating = action.type === 'card';
    if (creating ? p.step !== 'card' || action.boardId !== p.boardId : action.cardId !== p.cardId) return p;
    const { assigneeIds, priority, dueDate } = action.fields;
    const saved = {
      ...p, cardId: action.cardId, columnId: creating ? action.fields.columnId : p.columnId,
      assigned: assigneeIds === undefined ? p.assigned : !!assigneeIds.length,
      prioritized: priority === undefined ? p.prioritized : priority !== 'none',
      dated: dueDate === undefined ? p.dated : !!dueDate,
    };
    if (creating || (p.step === 'assignee' && saved.assigned) || (p.step === 'priority' && saved.prioritized) || (p.step === 'due' && saved.dated)) return advance(saved);
    return saved;
  }
  if (action.type === 'move' && p.cardId === action.cardId && action.columnId !== p.columnId) {
    const moved = { ...p, moved: true, columnId: action.columnId };
    return p.step === 'move' ? advance(moved) : moved;
  }
  return p;
}

export function practiceAction(action: PracticeAction) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('flowboard:practice', { detail: action }));
}
