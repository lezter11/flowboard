'use client';

import { writeClipboard } from '@/lib/write-clipboard';
import { createPortal } from 'react-dom';
import {
  SettingsGroup,
  Step,
  Overview,
  SettingsLoading,
  StatusPill,
  statusTone,
  IntegrationMark,
} from './parts';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { GithubConnection, GithubIntegration } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { DELIVERY_TEXT, readRepositories, secretReplaced, withNewSecret, type ShownSecret } from '@/lib/github';
import { usePollKeys } from '@/components/polling';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ErrorNote } from '@/components/ui/error-note';
import { Icon } from '@/components/ui/icon';

const timestamp = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function CopyField({ label, value, help }: { label: string; value: string; help?: string }) {
  const id = useId();
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle');
  useEffect(() => setState('idle'), [value]);
  const copy = async () => {
    try {
      await writeClipboard(value);
      setState('copied');
    } catch {
      setState('blocked');
    }
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="github-copy">
        <input
          className="control"
          id={id}
          readOnly
          value={value}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={help ? `${id}-help` : undefined}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          className="btn"
          type="button"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() => void copy()}
        >
          <Icon name="copy" />
          {state === 'copied' ? 'Copied' : 'Copy'}
        </button>
      </div>
      {help && (
        <p className="field-help" id={`${id}-help`}>
          {help}
        </p>
      )}
      <span role="status">
        {state === 'copied'
          ? label + ' copied.'
          : state === 'blocked'
            ? 'Copy was blocked. Select the text and copy it.'
            : ''}
      </span>
    </div>
  );
}

type Asking = 'secret' | 'disconnect' | null;

/** Owner and Project Manager only: the caller passes a project just for them, and the server checks the role again. */
export function useGithubSettings(projectId: string | undefined, actorId: string) {
  const queryKey = ['github', projectId, actorId] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => api.getGithub(projectId!),
    enabled: !!projectId && !!actorId,
    retry: false,
  });
  usePollKeys([queryKey], !!projectId && !!actorId && !!query.data?.connection);
  return { queryKey, query };
}

export function GithubPanel({
  overview,
  projectId,
  projectName,
  github,
  archived,
}: {
  overview: HTMLDivElement | null;
  projectId: string;
  projectName: string;
  github: ReturnType<typeof useGithubSettings>;
  archived: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const { queryKey, query } = github;
  // The secret lives here only. It is never put in the shared cache or in browser storage.
  // It stays until the person closes it; a refresh can only mark it as replaced.
  const [shown, setShown] = useState<(ShownSecret & { secret: string }) | null>(null);
  const [repositories, setRepositories] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const secretBox = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const connection = query.data?.connection ?? null;
  const replaced = !!shown && !!query.data && secretReplaced(shown, connection);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await work();
    } catch (err) {
      if (!alive.current) return;
      setError(err);
      if (err instanceof ApiError && [403, 404, 409].includes(err.status)) void query.refetch();
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const accept = async (load: () => Promise<{ connection: GithubConnection; secret: string }>) => {
    const data = await withNewSecret(queryClient, queryKey, load);
    if (!alive.current) return;
    setShown({ id: data.connection.id, version: data.connection.version, secret: data.secret });
    setAsking(null);
    requestAnimationFrame(() => secretBox.current?.focus());
  };
  const connect = (event: FormEvent) => {
    event.preventDefault();
    const read = readRepositories(repositories);
    setProblem(read.problem);
    if (!read.problem)
      void run(() => accept(() => api.connectGithub(projectId, { repositories: read.repositories })));
  };
  const confirm = () =>
    run(async () => {
      if (!connection) return;
      if (asking === 'secret')
        return accept(() => api.newGithubSecret(projectId, connection.id, connection.version));
      await api.disconnectGithub(projectId, connection.id);
      if (!alive.current) return;
      setShown(null);
      setAsking(null);
      setNotice('GitHub is disconnected.');
      queryClient.setQueryData<GithubIntegration>(queryKey, (previous) => ({
        ...previous,
        available: true,
        connection: null,
      }));
      requestAnimationFrame(() => heading.current?.focus());
    });

  // An older server does not know this address yet: the same calm message as "not available".
  const missing = query.error instanceof ApiError && query.error.status === 404;
  const unavailable = missing || query.data?.available === false;
  const githubStatus = query.isPending
    ? 'Checking…'
    : unavailable
      ? 'Unavailable'
      : query.isError || connection?.needsNewSecret
        ? 'Needs attention'
        : connection
          ? connection.lastDelivery ? 'Connected' : 'Waiting for GitHub'
          : 'Not connected';

  return (
    <>
      {overview &&
        createPortal(
          <Overview
            name="GitHub"
            description="See pull requests on project cards."
            status={githubStatus}
            activity={
              !unavailable && !query.isError && connection?.lastDelivery
                ? 'Last message ' + timestamp(connection.lastDelivery.at)
                : 'No messages yet'
            }
          />,
          overview,
        )}
      <section className="github-panel" id="github" aria-labelledby={`${id}-title`} aria-busy={query.isFetching}>
        <SettingsGroup
          title={
            <span className="pref-group-title" id={`${id}-title`} ref={heading} tabIndex={-1}>
              <IntegrationMark name="GitHub" size="sm" />
              GitHub
            </span>
          }
          help={projectName}
          action={
            query.isSuccess &&
            !unavailable && (
              <div className="pref-inline pref-status-meta">
                {connection?.lastDelivery && (
                  <span className="field-help">Last message {timestamp(connection.lastDelivery.at)}</span>
                )}
                <StatusPill tone={statusTone(githubStatus)}>
                  <span role="status">{githubStatus}</span>
                </StatusPill>
              </div>
            )
          }
        >
          <div className="pref-pad pref-github">
            <p className="field-help">
              Show pull requests on cards. Put a card’s key
              {query.data?.exampleCardKey ? ` (for example, ${query.data.exampleCardKey})` : ''} in the branch
              name, title or description of a pull request.
            </p>
            {notice && <p role="status">{notice}</p>}
            {query.isPending && <SettingsLoading rows={4} />}
            {unavailable && (
              <div className="note">
                <Icon name="info" />
                <span>GitHub isn’t ready on this Flowboard yet. There is nothing you need to do.</span>
              </div>
            )}
            {query.isError && !missing && <ErrorNote error={query.error} onRetry={() => void query.refetch()} />}
            {error != null && !asking && <ErrorNote error={error} />}

            {shown && (
              <div
                className="github-secret"
                ref={secretBox}
                tabIndex={-1}
                role="group"
                aria-label="Your new secret"
              >
                {replaced ? (
                  <p role="status">
                    <strong>This secret no longer works.</strong> Someone made a new one or disconnected GitHub.
                  </p>
                ) : (
                  <p>
                    <strong>Copy this secret now.</strong> Flowboard shows it only once. If you lose it, make a new
                    one.
                  </p>
                )}
                <CopyField label="Secret" value={shown.secret} />
                <div className="row">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      setShown(null);
                      requestAnimationFrame(() => heading.current?.focus());
                    }}
                  >
                    {replaced ? 'Close' : 'I saved it, hide it'}
                  </button>
                </div>
              </div>
            )}

            {!query.isError && !unavailable && query.data && !connection && (
              <form onSubmit={connect}>
                <Step
                  number={1}
                  title="Choose repositories"
                  help="Choose which repositories can send pull requests, or leave the list blank."
                >
                  <div className="field">
                    <label className="field-label" htmlFor={`${id}-repos`}>
                      Only these repositories (optional)
                    </label>
                    <textarea
                      className="control textarea"
                      id={`${id}-repos`}
                      rows={2}
                      value={repositories}
                      disabled={archived || busy}
                      placeholder="acme/website"
                      spellCheck={false}
                      aria-invalid={!!problem}
                      aria-describedby={`${id}-repos-help`}
                      onChange={(event) => {
                        setRepositories(event.target.value);
                        setProblem(null);
                      }}
                    />
                    <p className="field-help" id={`${id}-repos-help`}>
                      One per line, as owner/name. Leave it empty to accept every repository you add the webhook
                      to.
                    </p>
                    {problem && (
                      <p className="field-note" role="alert">
                        {problem}
                      </p>
                    )}
                  </div>
                </Step>
                <Step number={2} title="Connect" help="Create a webhook address and a one-time secret.">
                  <div className="row">
                    <button className="btn primary" type="submit" disabled={archived || busy} aria-busy={busy}>
                      {busy ? 'Connecting…' : 'Connect GitHub'}
                    </button>
                    {archived && <span className="field-help">Reopen the project to connect it.</span>}
                  </div>
                </Step>
                <Step
                  number={3}
                  title="Add the webhook in GitHub"
                  help="You’ll need admin access to Settings → Webhooks. Paste the address and secret, choose application/json and select only Pull requests."
                />
              </form>
            )}

            {!query.isError && connection && (
              <>
                {!shown && connection.needsNewSecret && (
                  <div className="note warn" role="status">
                    <Icon name="alert" />
                    <span>
                      <strong>GitHub needs a new secret.</strong> The old one stopped working after a server
                      change. Make a new secret and paste it into GitHub.
                    </span>
                  </div>
                )}
                {!connection.secretSetBy.managesProject && (
                  <div className="note warn">
                    <Icon name="alert" />
                    <span>
                      {connection.secretSetBy.displayName} made the current secret and no longer manages this
                      project. Make a new secret to be safe.
                    </span>
                  </div>
                )}
                <h4>Add the webhook in GitHub</h4>
                <CopyField label="Webhook address" value={connection.webhookUrl} />
                <details open={!!shown || !connection.lastDelivery}>
                  <summary className="btn ghost">How to set it up in GitHub</summary>
                  <ol className="github-steps">
                    <li>
                      Open your repository on GitHub and choose <strong>Settings</strong>, then{' '}
                      <strong>Webhooks</strong>. You need admin access.
                    </li>
                    <li>
                      Choose <strong>Add webhook</strong>.
                    </li>
                    <li>
                      Paste the webhook address into <strong>Payload URL</strong>.
                    </li>
                    <li>
                      Set <strong>Content type</strong> to <strong>application/json</strong>.
                    </li>
                    <li>
                      Paste the secret into <strong>Secret</strong>.
                    </li>
                    <li>
                      Choose <strong>Let me select individual events</strong>. Tick <strong>Pull requests</strong>{' '}
                      and untick everything else.
                    </li>
                    <li>
                      Keep <strong>Active</strong> ticked and choose <strong>Add webhook</strong>.
                    </li>
                  </ol>
                  <p className="field-help">
                    For every repository in an organization, do the same in the organization’s settings. To change
                    a secret later, choose Edit next to the webhook.
                  </p>
                </details>
                <dl className="github-facts">
                  <div>
                    <dt>Last message</dt>
                    <dd>
                      {connection.lastDelivery ? (
                        <>
                          <time dateTime={connection.lastDelivery.at}>
                            {timestamp(connection.lastDelivery.at)}
                          </time>
                          <br />
                          <small>{DELIVERY_TEXT[connection.lastDelivery.result]}</small>
                        </>
                      ) : (
                        <>
                          Nothing yet
                          <br />
                          <small>If GitHub shows 401 next to a delivery, the secret does not match. Copy it again.</small>
                        </>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Repositories</dt>
                    <dd>
                      {connection.repositories.length
                        ? connection.repositories.join(', ')
                        : 'Any repository with this secret'}
                      {connection.repositories.length > 0 && (
                        <>
                          <br />
                          <small>To change the list, disconnect and connect again.</small>
                        </>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Secret made by</dt>
                    <dd>
                      {connection.secretSetBy.displayName},{' '}
                      <time dateTime={connection.secretSetAt}>{timestamp(connection.secretSetAt)}</time>
                    </dd>
                  </div>
                </dl>
                <p className="field-help">
                  Everyone who can open a card sees the titles of its pull requests, private repositories included.
                </p>
                <div className="row">
                  <button
                    className="btn"
                    type="button"
                    disabled={archived || busy}
                    onClick={() => {
                      setError(null);
                      setAsking('secret');
                    }}
                  >
                    Make a new secret
                  </button>
                  <button
                    className="btn ghost pref-danger"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setAsking('disconnect');
                    }}
                  >
                    Disconnect
                  </button>
                </div>
              </>
            )}
          </div>
        </SettingsGroup>
      </section>
      <DialogLayer
        open={!!asking && !!connection}
        onClose={() => {
          if (!busy) setAsking(null);
        }}
        labelledBy={`${id}-ask`}
        describedBy={`${id}-ask-copy`}
      >
        <div className="dialog-head">
          <div className="dialog-head-copy">
            <h2 id={`${id}-ask`}>{asking === 'secret' ? 'Make a new secret?' : 'Disconnect GitHub?'}</h2>
          </div>
        </div>
        <div className="dialog-body">
          <p className="confirm-copy" id={`${id}-ask-copy`}>
            {asking === 'secret'
              ? 'The current secret stops working at once. Pull requests stop updating until you paste the new one into GitHub.'
              : `Cards in ${projectName} stop getting pull request updates. Pull requests already on cards stay. Remember to delete the webhook in GitHub too.`}
          </p>
          {error != null && <ErrorNote error={error} focusOnMount />}
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          <button className="btn" type="button" data-autofocus disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </button>
          <button
            className={`btn ${asking === 'secret' ? 'primary' : 'danger'}`}
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? 'Working…' : asking === 'secret' ? 'Make a new secret' : 'Disconnect'}
          </button>
        </footer>
      </DialogLayer>
    </>
  );
}
