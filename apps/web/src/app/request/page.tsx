'use client';

import '../desktop-pages.css';
import { DateField } from '@/components/ui/date-field';
import { LogoMark } from '@/components/ui/logo-mark';
import { Icon } from '@/components/ui/icon';
import { LoadingRows } from '@/components/ui/loading-rows';
import { EmptyState } from '@/components/ui/empty-state';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';

const labels = {todo:'To do',active:'In progress',done:'Done'};

export default function Page() {
  const token = useSearchParams().get('key') ?? '';
  return <RequestPage key={token} token={token}/>;
}

function RequestPage({token}:{token:string}) {
  const [rows,setRows] = useState<Awaited<ReturnType<typeof api.requestForm>>['data']['requests']>();
  const [notice,setNotice] = useState('Checking the link…');
  const [busy,setBusy] = useState(false);
  const [date,setDate] = useState('');
  useEffect(()=>{
    let live = true;
    api.requestForm({token,action:'history'}).then(({data})=>{
      if (live) { setRows(data.requests); setNotice(''); }
    },()=>{ if (live) setNotice('This form is unavailable. Check the link or try again later.'); });
    return ()=>{ live=false; };
  },[token]);
  async function submit(form:HTMLFormElement) {
    const values = new FormData(form);
    setBusy(true);
    setNotice('Sending…');
    try {
      const {data} = await api.requestForm({token,action:'submit',input:{
        title:String(values.get('title')),description:String(values.get('details')),dueDate:date || null,
      }});
      setRows(data.requests);
      form.reset();
      setDate('');
      setNotice('Request sent.');
    } catch (error) {
      setNotice(error instanceof ApiError && error.status===422 ? 'Check the title, details and due date. Use up to 200 characters for the title and 4,000 for details.' :
        error instanceof ApiError && error.status===429 ? 'Too many requests. Try again in an hour.' :
        'We couldn’t confirm your request. Check the link and your past requests before trying again.');
    } finally { setBusy(false); }
  }
  const sent = notice === 'Request sent.';
  return <main className="request-frame">
    <section className="request-sheet">
    <div className="request-brand"><LogoMark size={32}/> Flowboard</div>
    <h1>{sent ? 'Request sent' : !rows && notice !== 'Checking the link…' ? 'Request form unavailable' : 'Send a request'}</h1>
    {!rows && notice === 'Checking the link…'
      ? <LoadingRows label={notice} rows={3} />
      : sent ? <div className="request-sent" role="status">
          <Icon name="check-circle" />Request sent.
          <button type="button" className="btn" onClick={()=>{setNotice('');requestAnimationFrame(()=>document.getElementById('requestTitle')?.focus());}}>Send another</button>
        </div> : notice && <p role="status" className={rows ? 'note' : 'request-unavailable'}>{notice}</p>}
    {rows && <>
      <form aria-busy={busy} hidden={sent} onSubmit={e=>{e.preventDefault(); if (!busy) void submit(e.currentTarget);}}>
        <fieldset disabled={busy}>
          <label className="dialog-field">Title<input className="control" id="requestTitle" required name="title" maxLength={200} pattern=".*\S.*" /></label>
          <label className="dialog-field">Details<textarea className="control" rows={5} name="details" maxLength={4000}/></label>
          <div className="dialog-field"><label htmlFor="requestDate">Due date (optional)</label><DateField id="requestDate" label="Due date (optional)" className="control" value={date} disabled={busy} onChange={setDate} /></div>
          <button className="btn primary" type="submit">{busy ? 'Sending…' : 'Send request'}</button>
        </fieldset>
      </form>
      <h2>Your requests</h2>
      {!rows.length && <EmptyState>No requests yet.</EmptyState>}
      {rows.map((row,i)=><div className="request-row" key={i}><bdi>{row.title}</bdi><span className={`badge ${row.category}`}>{labels[row.category]}</span></div>)}
    </>}
    </section>
  </main>;
}
