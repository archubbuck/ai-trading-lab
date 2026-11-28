'use client';

import { useEffect, useState } from 'react';

const labels = {
  research:'Research activity',portfolio:'Paper portfolio performance',risk:'Paper risk events',failedJobs:'Failed jobs'
};
const status = {delivered:'Delivered',pending:'Pending delivery',suppressed:'Suppressed after a preference change','delivery-failed':'Delivery failed'};

async function request(settings,signal) {
  const response=await fetch('/api/daily-reports',{
    cache:'no-store', signal, ...(settings && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(settings)})
  });
  const body=await response.json();
  if (!response.ok) throw Error(response.status===403 ? 'Sign in to view your reports.' : body.error);
  return body;
}

function dollars(minor) {
  if (minor===null) return 'Unavailable';
  const amount=BigInt(minor);
  const absolute=amount<0n ? -amount : amount;
  return (amount<0n ? '−' : '') + '$' + (absolute/100n).toLocaleString() + '.' + String(absolute%100n).padStart(2,'0');
}

function ReportBody({body}) {
  const {research,portfolio,risk,failedJobs}=body;
  return <dl>
    {research && <><dt>Research activity</dt><dd>{research.completedJobs} jobs completed · {research.discoveredLeads} leads found · {research.approvedDrafts} drafts approved</dd></>}
    {portfolio && <><dt>Paper portfolio performance</dt><dd>
      {portfolio.valued} of {portfolio.books} portfolios valued · {portfolio.markedDuringDay} marked that day<br />
      Recorded equity {dollars(portfolio.equityMinor)} · Cash {dollars(portfolio.cashMinor)}<br />
      Change across {portfolio.comparable} comparable portfolios {dollars(portfolio.equityChangeMinor)}
    </dd></>}
    {risk && <><dt>Paper risk events</dt><dd>{risk.halts} halts · {risk.rejectedOrders} rejected orders · {risk.riskDenials} risk denials</dd></>}
    {failedJobs && <><dt>Failed jobs</dt><dd>{failedJobs.total}</dd></>}
  </dl>;
}

export default function Reports() {
  const [data,setData]=useState(null);
  const [preferences,setPreferences]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    request(null,controller.signal).then(result=>{
      setData(result);
      setPreferences(result.preferences);
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return ()=>controller.abort();
  },[]);

  async function update(settings) {
    setBusy(true);
    setError('');
    try {
      const result=await request(settings);
      setData(result);
      setPreferences(result.preferences);
    } catch(error) { setError(error.message); }
    finally { setBusy(false); }
  }

  return <main>
    <header><div><h1>Daily reports</h1><a href="/research-sources">Research sources</a></div></header>
    {error && <p role="alert">{error}</p>}
    {data && <>
      <section className="panel">
        <h2>Report preferences</h2>
        <p>Choose what to receive in your private inbox for each completed UTC day.</p>
        <form onSubmit={event=>{event.preventDefault();update(preferences);}}>
          {Object.entries(labels).map(([key,label])=><p key={key}>
            <label><input type="checkbox" checked={preferences[key]}
              onChange={event=>setPreferences({...preferences,[key]:event.target.checked})} /> {label}</label>
          </p>)}
          <button disabled={busy}>Save preferences</button>{' '}
          <button type="button" disabled={busy} onClick={()=>update()}>Refresh inbox</button>
        </form>
      </section>
      <section className="panel">
        <h2>Inbox</h2>
        {data.reports.length===0 && <p>No reports yet.</p>}
        {data.reports.map(report=><article key={report.day}>
          <h3>{report.day} UTC</h3><p>{status[report.status]}{report.attempt>0 && ' · '+report.attempt+' delivery attempts'}</p>
          {report.body && <ReportBody body={report.body} />}
        </article>)}
      </section>
    </>}
  </main>;
}
