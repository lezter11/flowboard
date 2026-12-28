'use client';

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
        title:String(values.get('title')),description:String(values.get('details')),dueDate:String(values.get('date')) || null,
      }});
      setRows(data.requests);
      form.reset();
      setNotice('Request sent.');
    } catch (error) {
      setNotice(error instanceof ApiError && error.status===422 ? 'Check the title, details and due date. Use up to 200 characters for the title and 4,000 for details.' :
        error instanceof ApiError && error.status===429 ? 'Too many requests. Try again in an hour.' :
        'We couldn’t confirm your request. Check the link and your past requests before trying again.');
    } finally { setBusy(false); }
  }
  return <main style={{maxWidth:540,width:'100%',margin:'auto',padding:20,overflowWrap:'anywhere',overflowY:'auto',maxHeight:'100dvh'}}>
    <h1>Send a request</h1>
    <p role="status">{notice}</p>
    {rows && <>
      <form onSubmit={e=>{e.preventDefault(); if (!busy) void submit(e.currentTarget);}}>
        <fieldset disabled={busy} style={{display:'grid',gap:16,border:0,minWidth:0,padding:0,marginBlock:20}}>
          <label className="dialog-field">Title<input required name="title" maxLength={200} pattern=".*\S.*" style={{minHeight:44,minWidth:0}}/></label>
          <label className="dialog-field">Details<textarea rows={5} name="details" maxLength={4000}/></label>
          <label className="dialog-field">Due date (optional)<input type="date" name="date" style={{minHeight:44,minWidth:0}}/></label>
          <button className="btn primary" style={{minHeight:44}}>Send request</button>
        </fieldset>
      </form>
      <h2>Your recent requests</h2>
      {!rows.length && <p>No requests yet.</p>}
      {rows.map((row,i)=><p key={i}><bdi>{row.title}</bdi> · {labels[row.category]}</p>)}
    </>}
  </main>;
}
