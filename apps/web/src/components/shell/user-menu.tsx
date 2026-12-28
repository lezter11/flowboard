'use client';

import { useState, type ReactNode } from 'react';
import { Avatar } from '@/components/ui/avatar';
import { MenuButton } from '@/components/ui/action-menu';
import { takeTour } from '@/lib/tours';
import { useSession } from '@/lib/session';

/** Account menu: who is signed in (read only), Settings, Integrations, Sign out. It opens above the sidebar's user row. */
export function UserMenu({ className, label, settingsProject, children }: { className?: string; label: string; /** Keeps Settings on the project the sidebar shows. */ settingsProject?: string | null; children: ReactNode }) {
  const { state, signOut } = useSession();
  const actor = state.status === 'ready' ? state.session.actor : null;
  const [busy, setBusy] = useState(false);
  if (!actor) return null;
  const settings = (tab: string) => `/settings?tab=${tab}${settingsProject ? `&project=${encodeURIComponent(settingsProject)}` : ''}`;
  return (
    <MenuButton tour="account"
      label={label} menuLabel="Account" className={className} align="start" prefer="above"
      header={(
        <div className="user-menu-who">
          <Avatar id={actor.id} name={actor.displayName} avatarUrl={actor.avatarUrl} />
          <span><strong>{actor.displayName}</strong><small>{actor.email}</small></span>
        </div>
      )}
      items={[
        { kind: 'link', label: 'Settings', icon: 'settings', href: settings('account') },
        { kind: 'link', label: 'Integrations', icon: 'lock', href: settings('integrations') },
        { kind: 'button', label: 'Start walkthrough', icon: 'grid', onSelect: () => window.dispatchEvent(new Event('start-practice')) },
        { kind: 'button', label: 'Take the tour', icon: 'grid', onSelect: () => takeTour('welcome') },
        { kind: 'separator' },
        { kind: 'button', label: busy ? 'Signing out…' : 'Sign out', icon: 'arrow-right', disabled: busy, stay: true, onSelect: () => { setBusy(true); void signOut(); } },
      ]}
    >
      {children}
    </MenuButton>
  );
}
