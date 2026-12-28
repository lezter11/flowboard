'use client';
import { SettingsGroup, SettingRow, SaveBar } from '../settings/parts';
import { Timezone } from '../settings/timezone';
import { SelectMenu } from './select-menu';
import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SessionWorkspaceSummary } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { validTimezone, workspaceDraftDirty, workspaceDrafts } from '@/lib/preferences-state';
import { ErrorNote } from './error-note';
import { useToast } from './toasts';

function WorkspaceForm({ workspace, actorId }: { workspace: SessionWorkspaceSummary; actorId: string }) {
  const session = useMemo(() => workspaceDrafts.forWorkspace(actorId, workspace), [actorId, workspace.id]);
  const draft = useSyncExternalStore(session.subscribe, session.get, session.get);
  const client = useQueryClient();
  const toast = useToast();
  const [validation, setValidation] = useState('');
  useEffect(() => session.observe(workspace), [workspace, session]);
  const dirty = workspaceDraftDirty(draft);
  const conflict = workspace.version !== draft.expectedVersion;
  const save = useMutation({
    mutationFn: () =>
      api.updateWorkspace(workspace.id, {
        name: draft.name.trim(),
        timezone: draft.timezone.trim(),
        expectedVersion: draft.expectedVersion,
      }),
    onSuccess: async (response) => {
      session.observe(response.data);
      await client.invalidateQueries();
      toast('Workspace preferences saved', { icon: 'check' });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: ['session'] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || save.isPending || conflict) return;
    if (!draft.name.trim() || draft.name.trim().length > 100) {
      setValidation('Enter a workspace name from 1 to 100 characters.');
      return;
    }
    if (!validTimezone(draft.timezone)) {
      setValidation('Choose a supported timezone, such as Asia/Kolkata, America/New_York or UTC.');
      return;
    }
    setValidation('');
    save.mutate();
  };
  return (
    <form onSubmit={submit}>
      <SettingRow label="Workspace name" htmlFor="workspaceName">
        <input
          className="control"
          id="workspaceName"
          maxLength={100}
          value={draft.name}
          disabled={save.isPending}
          onChange={(e) => session.update({ name: e.target.value })}
        />
      </SettingRow>
      <SettingRow
        htmlFor="workspaceTimezone"
        label="Time zone"
        help="Sets when Today and Overdue change for your team. Card due dates stay the same."
      >
        <Timezone
          zone={draft.timezone}
          disabled={save.isPending}
          change={(timezone) => session.update({ timezone })}
        />
      </SettingRow>
      {conflict && (
        <div className="note warn">
          <p>
            These preferences changed since you started editing. Your values are kept. Current values:{' '}
            {workspace.name} · {workspace.timezone}.
          </p>
          <button
            className="btn"
            type="button"
            onClick={() => {
              session.useLatestVersion(workspace);
              save.reset();
            }}
          >
            Use latest version, keep my values
          </button>
        </div>
      )}
      {validation && <ErrorNote text={validation} focusOnMount />}
      {save.error && <ErrorNote error={save.error} focusOnMount />}
      <SaveBar
        dirty={dirty}
        subject="workspace"
        busy={save.isPending}
        blocked={conflict}
        discard={() => {
          session.update({
            name: workspace.name,
            timezone: workspace.timezone,
            baseName: workspace.name,
            baseTimezone: workspace.timezone,
            expectedVersion: workspace.version,
          });
          save.reset();
          setValidation('');
        }}
      />
    </form>
  );
}
export function WorkspacePreferences({
  actorId,
  workspaces,
  currentWorkspaceId,
}: {
  actorId: string;
  workspaces: SessionWorkspaceSummary[];
  currentWorkspaceId?: string;
}) {
  const [id, setId] = useState('');
  const selected = workspaces.find((w) => w.id === (id || currentWorkspaceId)) ?? workspaces[0];
  return (
    <SettingsGroup title="General" help="Only workspaces you own appear here.">
      {!selected || !actorId ? (
        <p className="pref-pad" role="status">
          Sign in with the workspace Owner account to edit these preferences. Unsent values are kept in this tab.
        </p>
      ) : (
        <>
          {workspaces.length > 1 && (
            <SettingRow label="Your workspace" htmlFor="preferenceWorkspace">
              <SelectMenu
                id="preferenceWorkspace"
                label="Your workspace"
                value={selected.id}
                onChange={setId}
                options={workspaces.map((w) => ({ value: w.id, label: w.name }))}
              />
            </SettingRow>
          )}
          <WorkspaceForm key={actorId + ':' + selected.id} actorId={actorId} workspace={selected} />
        </>
      )}
    </SettingsGroup>
  );
}
