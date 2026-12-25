import { EMPTY_FILTERS, type Filters } from './board-model.ts';

export const DUE_LABELS: Record<Filters['due'], string> = { any: 'Any date', overdue: 'Overdue', today: 'Due today', upcoming: 'After today', none: 'No due date' };
export const PRIORITY_LABELS: Record<Filters['priority'], string> = { any: 'Any priority', none: 'None', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

export interface FilterChip { key: 'assignees' | 'due' | 'priority' | 'column'; label: string; /** What to change to remove just this filter. */ clear: Partial<Filters> }

/** One removable chip per active filter, in the order of the Filter menu. The search text is not a chip: its own field shows it. */
export function filterChips(filters: Filters, personName: (id: string) => string | undefined, columnName: (key: string) => string | undefined): FilterChip[] {
  const chips: FilterChip[] = [];
  if (filters.assignees.length) chips.push({ key: 'assignees', label: filters.assignees.map((id) => personName(id) ?? 'Someone who left').join(', '), clear: { assignees: EMPTY_FILTERS.assignees } });
  if (filters.due !== 'any') chips.push({ key: 'due', label: DUE_LABELS[filters.due], clear: { due: 'any' } });
  if (filters.priority !== 'any') chips.push({ key: 'priority', label: filters.priority === 'none' ? 'No priority' : `${PRIORITY_LABELS[filters.priority]} priority`, clear: { priority: 'any' } });
  if (filters.column) chips.push({ key: 'column', label: columnName(filters.column) ?? 'Column no longer here', clear: { column: '' } });
  return chips;
}
