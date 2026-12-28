'use client';

import { Icon } from '@/components/ui/icon';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingRows } from '@/components/ui/loading-rows';
import { SelectMenu } from '@/components/ui/select-menu';
import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { PrMovesResponse } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { DialogLayer } from '@/components/ui/dialog-layer';

export function PrMovesDialog({ boardId, actorId, close }: { boardId:string; actorId:string; close:()=>void }) {
  const query = useQuery({
    queryKey: ['pr-moves', boardId, actorId],
    queryFn: () => api.prMoves(boardId),
    retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false,
  });
  return <DialogLayer open onClose={close} labelledBy="prMoveTitle" className="cols-dialog">
    <div className="dialog-head">
      <h2 id="prMoveTitle">Pull request moves</h2>
      <button className="dialog-close" type="button" aria-label="Close" onClick={close}><Icon name="x" /></button>
    </div>
    <div className="dialog-body col-editor">
      {query.isFetching ? <LoadingRows label="Loading settings…" rows={2} /> : query.isError ? <p role="alert">Couldn’t load settings. Try again later.</p>
        : query.data?.data ? <MoveForm boardId={boardId} rule={query.data.data} close={close} />
        : <EmptyState>Pull request moves aren’t available yet.</EmptyState>}
    </div>
  </DialogLayer>;
}

function MoveForm({ boardId, rule, close }: { boardId:string; rule:NonNullable<PrMovesResponse['data']>; close:()=>void }) {
  const available = (id: string | null) => rule.columns.find(column => column.id === id)?.id ?? null;
  const [opened,setOpened] = useState(available(rule.opened));
  const [merged,setMerged] = useState(available(rule.merged));
  const save = useMutation({
    mutationFn: () => api.prMoves(boardId, { opened, merged, revision:rule.revision }),
    onSuccess: response => { if (response.data) close(); },
  });
  const options = rule.columns.map(column => ({ value: column.id, label: column.name }));
  return <>
    <p>Choose where linked cards go. Cards only move forward. A merge moves the card only when no other pull request is open.</p>
    <label>When opened<SelectMenu label="When opened" variant="field" value={opened ?? ''} onChange={value => setOpened(value || null)} options={[{ value: '', label: 'Off' }, ...options]} /></label>
    <label>When merged<SelectMenu label="When merged" variant="field" value={merged ?? ''} onChange={value => setMerged(value || null)} options={[{ value: '', label: 'Off' }, ...options]} /></label>
    {(save.isError || save.data?.data === null) && <p role="alert">Couldn’t save. Reopen settings and try again.</p>}
    <div className="pr-move-actions">
      <button className="btn primary" type="button" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  </>;
}
