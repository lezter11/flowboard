'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { writeClipboard } from '@/lib/write-clipboard';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { Icon } from '@/components/ui/icon';

export function RequestSettings({boardId,archived,onClose}:{boardId:string;archived:boolean;onClose:()=>void}) {
  const [link,setLink] = useState('');
  const [busy,setBusy] = useState(true);
  const [message,setMessage] = useState('');
  const [copied,setCopied] = useState('');
  async function change(action:'settings'|'replace'|'disable') {
    setBusy(true);
    setMessage('');
    setCopied('');
    try {
      const {data} = await api.requestForm({boardId,action});
      setLink(data.token ? location.origin + '/request?key=' + data.token : '');
    } catch {
      setLink('');
      setMessage('The form is unavailable. Close and reopen to check again.');
    } finally { setBusy(false); }
  }
  useEffect(()=>{ void change('settings'); },[boardId]);
  async function copy() {
    try { await writeClipboard(link); setCopied('Copied'); }
    catch { setCopied('Copy was blocked. Select the link and copy it.'); }
  }
  return <DialogLayer open onClose={onClose} labelledBy="request-title" className="request-settings">
    <div className="dialog-head"><h2 id="request-title">Request form</h2>
      <button className="dialog-close" type="button" aria-label="Close" onClick={onClose}><Icon name="x" /></button></div>
    <div className="dialog-body">
      <p role="status">{busy ? 'Checking…' : message || <span className={link ? 'request-state is-on' : 'request-state'}>{link ? 'On' : 'Off'}</span>}</p>
      {archived ? <p>Requests are paused while archived. Turn off the link to keep it disabled after reopening.</p>
        : <p>Anyone with the link can sign in and send a card to the first column. They see only their own requests.</p>}
      {link && <div className="field">
        <label className="field-label" htmlFor="requestLink">Share this link</label>
        <div className="request-link">
          <input className="control" id="requestLink" readOnly value={link} onFocus={e=>e.target.select()} />
          <button className="btn" type="button" onClick={()=>void copy()}><Icon name="copy" />{copied === 'Copied' ? 'Copied' : 'Copy link'}</button>
        </div>
        <p className="field-help" role="status">{copied === 'Copied' ? 'Link copied.' : copied || 'Replacing or turning off the link stops the old one immediately.'}</p>
      </div>}
      {!message && !busy && <div className="pr-move-actions">
        {link && <button className="btn ghost" type="button" onClick={()=>void change('disable')}>Turn off</button>}
        {!archived && <button className={link ? 'btn' : 'btn primary'} type="button" onClick={()=>void change('replace')}>{link?'Replace link':'Turn on'}</button>}
      </div>}
    </div>
  </DialogLayer>;
}
