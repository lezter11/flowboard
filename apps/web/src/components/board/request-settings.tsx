'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { DialogLayer } from '@/components/ui/dialog-layer';

export function RequestSettings({boardId,archived,onClose}:{boardId:string;archived:boolean;onClose:()=>void}) {
  const [link,setLink] = useState('');
  const [busy,setBusy] = useState(true);
  const [message,setMessage] = useState('');
  async function change(action:'settings'|'replace'|'disable') {
    setBusy(true);
    setMessage('');
    try {
      const {data} = await api.requestForm({boardId,action});
      setLink(data.token ? location.origin + '/request?key=' + data.token : '');
    } catch {
      setLink('');
      setMessage('The form is unavailable. Close and reopen to check again.');
    } finally { setBusy(false); }
  }
  useEffect(()=>{ void change('settings'); },[boardId]);
  return <DialogLayer open onClose={onClose} labelledBy="request-title">
    <div className="dialog-head"><h2 id="request-title">Request form</h2>
      <button className="btn ghost" onClick={onClose}>Close</button></div>
    <div className="dialog-body">
      {archived ? <p>Requests are paused while archived. Turn off the link to keep it disabled after reopening.</p> : <p>Anyone with the link can sign in and send a card to the first column. They see only their own requests. Replacing or turning off the link stops the old link immediately.</p>}
      {link && <label>Share this link<input style={{width:'100%',minHeight:44}} readOnly value={link} onFocus={e=>e.target.select()} /></label>}
      <p role="status">{busy ? 'Checking…' : message || (link ? 'On' : 'Off')}</p>
      {!message && !busy && <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        {!archived && <button className="btn primary" style={{minHeight:44}} onClick={()=>void change('replace')}>{link?'Replace link':'Turn on'}</button>}
        {link && <button className="btn ghost" style={{minHeight:44}} onClick={()=>void change('disable')}>Turn off</button>}
      </div>}
    </div>
  </DialogLayer>;
}
