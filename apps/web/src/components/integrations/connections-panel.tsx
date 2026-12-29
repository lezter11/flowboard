'use client';

import { writeClipboard } from '@/lib/write-clipboard';
import { createPortal } from 'react-dom';
import {
  SettingsGroup,
  Overview,
  Step,
  SettingsLoading,
  StatusPill,
  statusTone,
  IntegrationMark,
} from '../settings/parts';
import { practiceAction } from '@/lib/practice-state';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { HostedMcpConnection } from '@flowboard/contracts';
import { hostedMcpApi } from '@/lib/hosted-mcp-api';
import { CONNECTION_PERMISSIONS } from '@/lib/hosted-mcp-state';
import { useSession } from '@/lib/session';
import { ErrorNote } from '@/components/ui/error-note';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ConnectionDuration } from './connection-duration';
import type { githubPromptBlock } from '@/lib/integration-prompt';
import { McpPromptHelp } from './mcp-prompt-help';

const timestamp = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ConnectionsPanel({
  overview,
  actorId,
  ...destination
}: {
  overview: HTMLDivElement | null;
  actorId: string;
  githubBlock: ReturnType<typeof githubPromptBlock>;
  projectName?: string;
  boardName?: string;
  columnName?: string;
}) {
  const { refetch: refetchSession } = useSession();
  const query = useQuery({
    queryKey: ['hosted-connections', actorId],
    queryFn: () => hostedMcpApi.connections(),
    enabled: !!actorId,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const connector = useQuery({
    queryKey: ['hosted-connector-url'],
    queryFn: () => hostedMcpApi.connectorUrl(),
    retry: false,
  });
  const [selected, setSelected] = useState<HostedMcpConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (query.isError) {
      setSelected(null);
      refetchSession();
    }
  }, [query.isError]);
  const disconnect = async () => {
    if (!selected || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await hostedMcpApi.disconnect(selected.id);
      if (!alive.current) return;
      setSelected(null);
      setNotice('App access disconnected.');
      await query.refetch();
      requestAnimationFrame(() => heading.current?.focus());
    } catch (err) {
      if (alive.current) {
        setError(err);
        refetchSession();
      }
    } finally {
      submitting.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const copyUrl = async () => {
    if (!connector.data || connector.isError) return;
    try {
      await writeClipboard(connector.data);
      practiceAction({ type: 'connections' });
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };
  // A refused refresh must hide old grants, even when React Query retains stale data.
  const connections = query.isError ? [] : (query.data ?? []);
  const lastUsed = connections
    .map((item) => item.lastUsedAt)
    .filter((date): date is string => !!date)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const status = query.isPending
    ? 'Checking…'
    : query.isError || connector.isError
      ? 'Needs attention'
      : lastUsed
        ? 'Connected'
        : connections.length
          ? 'Approved'
          : 'Not connected';
  const activity = query.isError
    ? 'Activity unavailable'
    : lastUsed
      ? 'Last used ' + timestamp(lastUsed)
      : connections.length
        ? 'No use recorded'
        : 'No activity yet';
  const setup = (
    <>
      <Step
        number={1}
        title="Copy this address"
        help={
          connections.length
            ? 'Use the same address to connect another project.'
            : 'This is the connector address for Flowboard.'
        }
      >
        <div className="pref-copy">
          <label className="sr-only" htmlFor="connectorUrl">
            Connector URL
          </label>
          <input
            className="control"
            id="connectorUrl"
            type="url"
            readOnly
            value={connector.isError ? '' : (connector.data ?? '')}
            aria-describedby={connector.isError ? 'connectorUrlHelp' : undefined}
          />
          <button
            className="btn"
            type="button"
            disabled={!connector.data || connector.isError}
            onClick={() => void copyUrl()}
          >
            {copied ? 'URL copied' : 'Copy Flowboard URL'}
          </button>
        </div>
        {connector.isError && (
          <span className="field-help" id="connectorUrlHelp">
            The connector URL is unavailable. Ask the Flowboard administrator to check its setup.
          </span>
        )}
        {copyFailed && <p role="status">Copy was blocked. Select the URL above and copy it.</p>}
        {connector.isError && <ErrorNote error={connector.error} onRetry={() => void connector.refetch()} />}
      </Step>
      <Step
        number={2}
        title="Add it in Claude"
        help="Open Settings → Connectors → Add custom connector. Name it Flowboard, paste the URL and click Add."
      />
      <Step
        number={3}
        title="Sign in and choose a project"
        help="Click Connect, sign in to Flowboard, choose a project, review the permissions and click Allow connection."
      />
    </>
  );
  return (
    <>
      {overview &&
        createPortal(
          <Overview
            name="Claude"
            description="Read and create cards from a conversation."
            status={status}
            activity={activity}
          />,
          overview,
        )}
      <div id="connections" role="region" aria-labelledby="claude-title">
        <SettingsGroup
          title={
            <span className="pref-group-title" id="claude-title" ref={heading} tabIndex={-1}>
              <IntegrationMark name="Claude" size="sm" />
              Claude
            </span>
          }
          help="Project roles and board access still apply."
          action={
            <StatusPill tone={statusTone(status)}>
              <span role="status">{status}</span>
            </StatusPill>
          }
        >
          <div className="pref-pad connection-body">
            {query.isPending ? (
              <SettingsLoading rows={4} />
            ) : (
              <>
                {notice && <p role="status">{notice}</p>}
                {query.isError && <ErrorNote error={query.error} onRetry={() => void query.refetch()} />}
                <ul className="connection-list" data-testid="connection-list" aria-label="Your app connections">
                  {connections.map((connection) => (
                    <li key={connection.id} className="connection-entry" data-connection-id={connection.id}>
                      <div className="connection-entry-head">
                        <div>
                          <h4>{connection.clientName}</h4>
                          <p>{connection.projectName}</p>
                        </div>
                      </div>
                      <dl className="connection-origins">
                        <div>
                          <dt>App origin</dt>
                          <dd>{connection.clientOrigin}</dd>
                        </div>
                        <div>
                          <dt>Returns to</dt>
                          <dd>{connection.redirectOrigin}</dd>
                        </div>
                      </dl>
                      <p className="field-help">
                        App identity is unverified. Approval does not confirm the app has connected.
                      </p>
                      <ul className="connection-permissions">
                        {connection.scopes.map((scope) => (
                          <li key={scope}>{CONNECTION_PERMISSIONS[scope]}</li>
                        ))}
                      </ul>
                      <ConnectionDuration offlineAccess={connection.offlineAccess} />
                      <dl className="connection-dates">
                        <div>
                          <dt>Approved</dt>
                          <dd>
                            <time dateTime={connection.createdAt}>{timestamp(connection.createdAt)}</time>
                          </dd>
                        </div>
                        <div>
                          <dt>Connection record expires</dt>
                          <dd>
                            <time dateTime={connection.expiresAt}>{timestamp(connection.expiresAt)}</time>
                          </dd>
                        </div>
                        <div>
                          <dt>Last used</dt>
                          <dd>
                            {connection.lastUsedAt ? (
                              <time dateTime={connection.lastUsedAt}>{timestamp(connection.lastUsedAt)}</time>
                            ) : (
                              'Not recorded'
                            )}
                          </dd>
                        </div>
                      </dl>
                      <div className="row">
                        <button
                          className="btn ghost pref-danger"
                          type="button"
                          onClick={() => {
                            setError(null);
                            setSelected(connection);
                          }}
                        >
                          Disconnect
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {connections.length ? (
                  <details className="pref-more">
                    <summary className="btn ghost">Connect another project</summary>
                    {setup}
                  </details>
                ) : (
                  setup
                )}
                <McpPromptHelp {...destination} />
              </>
            )}
          </div>
        </SettingsGroup>
      </div>
      <DialogLayer
        open={!!selected}
        onClose={() => {
          if (!busy) setSelected(null);
        }}
        labelledBy="disconnectTitle"
        describedBy="disconnectCopy"
      >
        <div className="dialog-head">
          <div className="dialog-head-copy">
            <h2 id="disconnectTitle">Disconnect app?</h2>
          </div>
        </div>
        <div className="dialog-body">
          <p id="disconnectCopy" className="confirm-copy">
            Disconnect {selected?.clientName} from {selected?.projectName}? This app will no longer be able to
            read, create or change cards using this connection. Cards it already created will remain.
          </p>
          {error != null && <ErrorNote error={error} focusOnMount />}
        </div>
        <footer className="dialog-foot">
          <button className="btn" type="button" data-autofocus disabled={busy} onClick={() => setSelected(null)}>
            Keep connection
          </button>
          <button className="btn danger" type="button" disabled={busy} onClick={() => void disconnect()}>
            {busy ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </footer>
      </DialogLayer>
    </>
  );
}
