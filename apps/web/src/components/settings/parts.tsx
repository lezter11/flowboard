import type { MouseEvent, ReactNode } from 'react';
import { LoadingRows } from '../ui/loading-rows';

type Content = { children?: ReactNode };

export function statusTone(status: string): 'neutral' | 'ok' | 'warn' {
  return status === 'Connected' ? 'ok' : status === 'Needs attention' ? 'warn' : 'neutral';
}

export function IntegrationMark({ name, size = 'md' }: { name: 'Claude' | 'GitHub'; size?: 'sm' | 'md' }) {
  const isClaude = name === 'Claude';
  return (
    <span
      className={`pref-brand ${isClaude ? 'is-claude' : 'is-github'}${size === 'sm' ? ' is-sm' : ''}`}
      aria-hidden="true"
    >
      {isClaude ? (
        <svg
          viewBox="0 0 24 24"
          width={size === 'sm' ? 14 : 20}
          height={size === 'sm' ? 14 : 20}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 2.5V8.5M12 15.5V21.5M15.5 12H21.5M2.5 12H8.5M14.47 9.53l4.25-4.25M14.47 14.47l4.25 4.25M9.53 14.47l-4.25 4.25M9.53 9.53L5.28 5.28" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          width={size === 'sm' ? 14 : 20}
          height={size === 'sm' ? 14 : 20}
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
        </svg>
      )}
    </span>
  );
}

export function SettingsGroup({
  title,
  help,
  children,
  danger = false,
  action,
}: Content & { title: ReactNode; help?: ReactNode; danger?: boolean; action?: ReactNode }) {
  return (
    <section className={danger ? 'pref-group destructive' : 'pref-group'}>
      <header>
        <div>
          <h3>{title}</h3>
          {help && <p>{help}</p>}
        </div>
        {action}
      </header>
      <div className="pref-card">{children}</div>
    </section>
  );
}
export function SettingRow({
  label,
  help,
  htmlFor,
  children,
  stacked = false,
  action = false,
}: Content & {
  label: ReactNode;
  help?: ReactNode;
  htmlFor?: string;
  stacked?: boolean;
  action?: boolean;
}) {
  const classes = ['pref-row'];
  if (stacked) classes.push('stacked');
  if (action) classes.push('is-action');
  const hasControl = children != null && children !== false;
  return (
    <div className={classes.join(' ')}>
      <div>
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <strong>{label}</strong>}
        {help && <div className="pref-help">{help}</div>}
      </div>
      {hasControl && <div className="pref-control">{children}</div>}
    </div>
  );
}
export function Switch({
  label,
  on,
  change,
  busy = false,
  description,
}: {
  label: string;
  on: boolean;
  change: (on: boolean) => void;
  busy?: boolean;
  description?: string;
}) {
  return (
    <button
      type="button"
      className="btn pref-switch"
      role="switch"
      aria-label={label}
      aria-describedby={description}
      aria-checked={on}
      aria-busy={busy}
      disabled={busy}
      onClick={() => change(!on)}
    >
      <span />
    </button>
  );
}
export function SaveBar({
  dirty,
  busy,
  blocked,
  discard,
  subject,
}: {
  dirty: boolean;
  busy: boolean;
  blocked?: boolean;
  discard: () => void;
  subject: string;
}) {
  if (!dirty && !busy) return null;
  return (
    <footer className="pref-save">
      <span role="status">Unsaved changes</span>
      <button
        type="button"
        className="btn"
        aria-label={'Discard ' + subject + (subject === 'name' ? ' change' : ' changes')}
        disabled={busy}
        onClick={discard}
      >
        Discard
      </button>
      <button
        type="submit"
        className="btn primary"
        aria-label={'Save ' + subject}
        disabled={busy || blocked || !dirty}
        aria-busy={busy}
      >
        {busy ? 'Saving…' : 'Save'}
      </button>
    </footer>
  );
}
export function StatusPill({ children, tone = 'neutral' }: Content & { tone?: 'neutral' | 'ok' | 'warn' }) {
  return <span className={'pref-pill ' + tone}>{children}</span>;
}
export function SettingsLoading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="pref-loading">
      <LoadingRows rows={rows} label="Loading settings…" />
    </div>
  );
}
export function Step({
  number,
  title,
  help,
  children,
}: Content & { number: number; title: string; help: string }) {
  return (
    <div className="pref-step">
      <span>{number}</span>
      <div>
        <h4>{title}</h4>
        <p>{help}</p>
        {children}
      </div>
    </div>
  );
}
export function Overview({
  name,
  description,
  status,
  activity,
}: {
  name: 'Claude' | 'GitHub';
  description: string;
  status: string;
  activity: string;
}) {
  const targetId = name === 'Claude' ? 'connections' : 'github';
  const jump = (event: MouseEvent<HTMLAnchorElement>) => {
    const section = document.getElementById(targetId);
    if (!section) return;
    event.preventDefault();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    const heading =
      (name === 'Claude' ? document.getElementById('claude-title') : null) ??
      section.querySelector<HTMLElement>('[tabindex="-1"]') ??
      section;
    heading.focus({ preventScroll: true });
    window.history.replaceState(null, '', `#${targetId}`);
  };
  return (
    <a href={`#${targetId}`} className="pref-overview" onClick={jump}>
      <strong>
        <IntegrationMark name={name} />
        {name}
      </strong>
      <p>{description}</p>
      <StatusPill tone={statusTone(status)}>{status}</StatusPill>
      <small>{activity}</small>
    </a>
  );
}
