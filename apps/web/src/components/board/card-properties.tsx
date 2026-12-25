'use client';

import type { ReactNode } from 'react';
import type { Card, ColumnSummary, PersonDisplay } from '@flowboard/contracts';
import { Avatar } from '@/components/ui/avatar';
import { toneFor } from '@/lib/board-model';
import { PRIORITIES } from '@/lib/card-fields';
import { dueInfo, formatShort } from '@/lib/dates';
import { formatPersonName } from '@/lib/person-name';

export const columnDot = (column: ColumnSummary) => `var(--dot-${toneFor(column)})`;
export const priorityDot = (priority: Card['priority']) => (priority === 'none' ? 'var(--line-strong)' : `var(--priority-dot-${priority})`);

/** Next to a field that Save changes has not sent yet. */
export function UnsavedMark({ show, children = 'Not saved' }: { show: boolean; children?: ReactNode }) {
  return show ? <span className="unsaved-mark">{children}</span> : null;
}

/** One line of the card: a quiet name on the left, its value or control on the right. */
export function PropertyRow({ label, htmlFor, unsaved = false, className = '', children, ...rest }: {
  label: string; htmlFor?: string; unsaved?: boolean; className?: string; children: ReactNode;
} & Pick<React.HTMLAttributes<HTMLDivElement>, 'onBlur' | 'onKeyDown'>) {
  return (
    <div className={`prop-row ${className}`} {...rest}>
      <div className="prop-label">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}</div>
      <div className="prop-value">{children}<UnsavedMark show={unsaved} /></div>
    </div>
  );
}

const Plain = ({ dot, muted, children }: { dot?: string; muted?: boolean; children: ReactNode }) => (
  <span className={`prop-plain${muted ? ' is-empty' : ''}`}>{dot && <i className="select-dot" style={{ background: dot }} aria-hidden="true" />}{children}</span>
);

export interface PropertyValues { columnId: string; priority: Card['priority']; assigneeIds: string[]; dueDate: string | null }

/** The same rows without controls: for Viewers, archived boards and duplicates, and while the card is still loading. */
export function ReadOnlyProperties({ values, columns, names, asOfDate, unsaved }: {
  values: PropertyValues; columns: ColumnSummary[]; names: Map<string, PersonDisplay>; asOfDate: string | null; unsaved?: ReadonlySet<string>;
}) {
  const column = columns.find((candidate) => candidate.id === values.columnId);
  const due = dueInfo(values.dueDate, column?.category === 'done', asOfDate);
  return (
    <div className="prop-list">
      <PropertyRow label="Status"><Plain dot={column && columnDot(column)} muted={!column}>{column?.name ?? 'Unavailable column'}</Plain></PropertyRow>
      <PropertyRow label="Priority" unsaved={unsaved?.has('priority')}><Plain dot={priorityDot(values.priority)} muted={values.priority === 'none'}>{PRIORITIES.find((p) => p.value === values.priority)?.label}</Plain></PropertyRow>
      <PropertyRow label="Assignees" unsaved={unsaved?.has('assigneeIds')}>
        {values.assigneeIds.length === 0 ? <Plain muted>Unassigned</Plain> : <div className="assignee-chips">{values.assigneeIds.map((id) => {
          const name = formatPersonName(names.get(id), 'Unknown member');
          return <span key={id} className="assignee-chip"><Avatar id={id} name={name} avatarUrl={names.get(id)?.avatarUrl} />{name}</span>;
        })}</div>}
      </PropertyRow>
      <PropertyRow label="Due date" unsaved={unsaved?.has('dueDate')}>
        <Plain muted={!values.dueDate}>{values.dueDate ? formatShort(values.dueDate) : 'No due date'}</Plain>
        {due?.state === 'overdue' && <span className="due-flag">{due.detail ?? 'Overdue'}</span>}
      </PropertyRow>
    </div>
  );
}
