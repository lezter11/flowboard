import type { ReactNode } from 'react';
import { Icon } from './icon';

export function EmptyState({ children, icon = 'inbox', action }: {
  children: ReactNode;
  icon?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Icon name={icon} />
      <div role="status">{children}</div>
      {action}
    </div>
  );
}
