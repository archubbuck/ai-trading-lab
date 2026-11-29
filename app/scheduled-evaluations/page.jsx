'use client';
import { useEffect,useState } from 'react';

const messages={
  MARKET_SESSION_NOT_SYNCHRONIZED:'Both watched symbols need synchronized bars through the latest completed session.',
  APPROVED_STRATEGY_REQUIRED:'Select an approved strategy version.',
  EVALUATION_SCHEDULE_DISABLED:'Save an evaluation configuration first.',
  STRATEGY_APPROVAL_CHANGED:'The strategy approval changed before publication.',
  DATASET_CUTOFF_OR_PROVENANCE_MISMATCH:'The historical snapshot did not match the pinned session.'
};

async function request(input,signal) {
  const response=await fetch('/api/scheduled-evaluations',{
    cache:'no-store',signal,...(input&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})
  });
  const result=await response.json();
  if (!response.ok) throw Error(response.status===403?'Sign in as a strategy reviewer.':messages[result.error]??result.error);
  return result;
}

export default function ScheduledEvaluations() {
  const [data,setData]=useState(null);
  const [symbol,setSymbol]=useState('AAPL');
  const [benchmark,setBenchmark]=useState('SPY');
  const [choice,setChoice]=useState('');
  const [enabled,setEnabled]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    request(null,controller.signal).then(result=>{
      setData(result);
      if (result.settings) {
        setSymbol(result.settings.symbol);
        setBenchmark(result.settings.benchmark);
        setChoice(result.settings.strategy+'@'+result.settings.version);
        setEnabled(result.settings.enabled);
      }
    }).catch(error=>{if (!controller.signal.aborted)setError(error.message);});
    return ()=>controller.abort();
  },[]);

  async function run(input) {
    setBusy(true);setError('');
    try { const result=await request(input); setData(previous=>({...previous,...result})); }
    catch(error) { setError(error.message); }
    finally { setBusy(false); }
  }

  const [strategy,version]=choice.split('@');
  return <main>
    <header><div><h1>Scheduled evaluations</h1><a href="/evaluations">Comparative evaluations</a></div></header>
    {error&&<p role="alert">{error}</p>}
    {busy&&<p role="status">Working…</p>}
    {data&&<>
      <section className="panel">
        <h2>Approved strategy</h2>
        <p>Automatic evaluation is {data.automatic?'enabled':'disabled'} for this deployment.</p>
        {data.approved.length===0&&!data.settings&&<p>Approve a strategy version in the registry to configure a schedule.</p>}
        <form onSubmit={event=>{event.preventDefault();run({action:'save',symbol,benchmark,strategy,version,enabled});}}>
          <p><label>Strategy version <select value={choice} required onChange={event=>setChoice(event.target.value)}>
            <option value="">Choose a version</option>
            {data.approved.map(entry=><option key={entry.id+'@'+entry.version} value={entry.id+'@'+entry.version}>{entry.id} · {entry.version}</option>)}
            {data.settings&&!data.approved.some(entry=>entry.id===data.settings.strategy&&entry.version===data.settings.version)&&
              <option value={data.settings.strategy+'@'+data.settings.version}>{data.settings.strategy} · approval inactive</option>}
          </select></label></p>
          <p><label>Watched symbol <input required maxLength={10} value={symbol} onChange={event=>setSymbol(event.target.value.toUpperCase())}/></label></p>
          <p><label>Watched benchmark <input required maxLength={10} value={benchmark} onChange={event=>setBenchmark(event.target.value.toUpperCase())}/></label></p>
          <p><label><input type="checkbox" checked={enabled} onChange={event=>setEnabled(event.target.checked)}/> Schedule after market close</label></p>
          <button disabled={busy||!choice}>Save configuration</button>{' '}
          <button type="button" disabled={busy||!data.settings} onClick={()=>run({action:'queue'})}>Queue latest completed session</button>{' '}
          <button type="button" disabled={busy} onClick={()=>run()}>Refresh runs</button>
        </form>
      </section>
      <section className="panel">
        <h2>Evaluation runs</h2>
        {data.runs.length===0?<p>No runs yet.</p>:<ul>{data.runs.map(job=><li key={job.id}>
          {job.session} · {job.symbol} · {job.strategy} · {job.result?.status??job.status}{' '}
          {job.result?.reason&&<span>{messages[job.result.reason]??job.result.reason}</span>}
          {job.result?.id&&<a href={'/evaluations?id='+encodeURIComponent(job.result.id)}>Open saved evidence</a>}{' '}
          {['running','unwinding'].includes(job.status)&&<button disabled={busy} onClick={()=>run({action:'advance',id:job.id})}>Advance run</button>}
        </li>)}</ul>}
      </section>
    </>}
  </main>;
}
