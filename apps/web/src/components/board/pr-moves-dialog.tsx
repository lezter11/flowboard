'use client';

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
    <div className="dialog-head"><h2 id="prMoveTitle">Pull request moves</h2></div>
    <div className="dialog-body col-editor">
      {query.isFetching ? <p role="status">Loading…</p> : query.isError ? <p role="alert">Couldn’t load settings. Try again later.</p>
        : query.data?.data ? <MoveForm boardId={boardId} rule={query.data.data} close={close} />
        : <p role="status">Pull request moves aren’t available yet.</p>}
      <button type="button" className="btn" style={{ minHeight:44 }} onClick={close}>Close</button>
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
  const options = rule.columns.map(column => <option key={column.id} value={column.id}>{column.name}</option>);
  return <>
    <p>Choose where linked cards go. Cards only move forward. A merge moves the card only when no other pull request is open.</p>
    <label>When opened<select className="control" style={{ minHeight:44, width:'100%' }} value={opened ?? ''} onChange={e => setOpened(e.target.value || null)}>
      <option value="">Off</option>{options}
    </select></label>
    <label>When merged<select className="control" style={{ minHeight:44, width:'100%' }} value={merged ?? ''} onChange={e => setMerged(e.target.value || null)}>
      <option value="">Off</option>{options}
    </select></label>
    {(save.isError || save.data?.data === null) && <p role="alert">Couldn’t save. Reopen settings and try again.</p>}
    <button className="btn primary" style={{ minHeight:44 }} type="button" disabled={save.isPending} onClick={() => save.mutate()}>Save changes</button>
  </>;
}
