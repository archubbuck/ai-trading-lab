'use client';
import {useState} from 'react';
import {singleAssetSpecs} from '../../lib/strategy-specs.mjs';
export default function Batches(){
 const [symbols,S]=useState('AAPL,MSFT,SPY'),[start,A]=useState('2022-01-01'),[end,Z]=useState('2025-12-31'),[ids,I]=useState(['momentum','trend','reversion']),[busy,B]=useState(false),[result,R]=useState(null),[error,E]=useState(''),[history,H]=useState([]),[historyStatus,setHistoryStatus]=useState(''),[cursor,setCursor]=useState(null),[historyBusy,setHistoryBusy]=useState(false);
 async function run(){B(true);E('');R(null);try{const response=await fetch('/api/batches',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({symbols:symbols.split(',').map(s=>s.trim()).filter(Boolean),strategies:ids,start,end,benchmarkSymbol:'SPY',capital:100000,costBps:10})});const data=await response.json();if(!response.ok)throw Error(data.error);R(data)}catch(e){E(e.message)}finally{B(false)}}
 async function recent(next=null,status=historyStatus){
  setHistoryBusy(true);
  E('');
  try{
   const params=new URLSearchParams();
   if(next)params.set('cursor',next);
   if(status)params.set('status',status);
   const response=await fetch('/api/batches?'+params);
   const data=await response.json();
   if(!response.ok)throw Error(data.error);
   H(previous=>next?[...previous,...data.batches]:data.batches);
   setCursor(data.nextCursor);
  }catch(error){E(error.message)}finally{setHistoryBusy(false)}
 }
 const fmt=n=>n==null?'N/A':n.toFixed(2);
 return <main><a href="/backtests">← Single stock backtest</a><h1>Batch research</h1><a href="/research-jobs">Durable research jobs →</a><a href="/portfolio">Shared-capital portfolio →</a><p className="muted">Independent $100,000 portfolios; 10 bps per side. IEX split-adjusted prices, no dividends. Not a shared portfolio or validated forward performance.</p><section className="panel"><label>Symbols (up to eight)<input value={symbols} onChange={e=>S(e.target.value)}/></label><div className="fields"><label>Start including warmup<input type="date" value={start} onChange={e=>A(e.target.value)}/></label><label>End<input type="date" value={end} onChange={e=>Z(e.target.value)}/></label></div>{singleAssetSpecs.filter(s=>s.id!=='benchmark').map(s=>s.id).map(id=><label key={id} style={{display:'flex',alignItems:'center',gap:8}}><input style={{width:'auto',margin:0}} type="checkbox" checked={ids.includes(id)} onChange={e=>I(old=>e.target.checked?[...old,id]:old.filter(x=>x!==id))}/>{id}</label>)}<p><button disabled={busy||!ids.length} onClick={run}>{busy?'Running…':'Run comparison'}</button></p>{error&&<p role="alert">{error}</p>}</section>{result&&<><p>{result.status} · {result.id?'Saved dataset-linked batch':'Not persisted'}</p>{result.failures.map(f=><p key={f.symbol} role="alert">{f.symbol}: {f.error}</p>)}{result.cohorts.map((rows,i)=><section className="panel" key={i}><h2>{rows[0].periodStart} – {rows[0].periodEnd} · {rows[0].sessions} sessions</h2><div className="scroll"><table><thead><tr>{['Symbol','Strategy','Return %','SPY control %','Excess %','Sharpe','Sortino','Drawdown %','Closed trades'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.symbol+r.strategy}><td>{r.symbol}</td><td>{r.strategy}</td>{['returnPct','benchmarkReturnPct','excessReturnPct','sharpe','sortino','maxDrawdownPct','closedTrades'].map(k=><td key={k}>{fmt(r.metrics[k])}</td>)}</tr>)}</tbody></table></div></section>)}</>}<section className="panel"><h2>Saved run history</h2>
  <label>Status<select value={historyStatus} disabled={historyBusy} onChange={event=>{setHistoryStatus(event.target.value);H([]);setCursor(null);recent(null,event.target.value)}}><option value="">All</option><option value="complete">Complete</option><option value="partial">Partial</option><option value="failed">Failed</option></select></label>
  <button disabled={historyBusy} onClick={()=>recent()}>Load recent runs</button>
  {history.map(run=><p key={run.id}>{new Date(run.created_at).toLocaleString()} · {run.mode} · {run.status} · <a href={'/api/batches?id='+run.id} download>Export run (JSON)</a></p>)}
  {cursor&&<button disabled={historyBusy} onClick={()=>recent(cursor)}>Load more</button>}
 </section></main>
}
