'use client';
import {useState} from 'react';
import {strategySpecs} from '../../lib/strategy-specs.mjs';

const fmt=value=>value==null?'N/A':value.toFixed(2);

export default function PortfolioClient({offline}){
 const [dataset,setDataset]=useState(null);
 const [importing,setImporting]=useState(offline);
 const [spread,setSpread]=useState(0),[commission,setCommission]=useState(0),[volume,setVolume]=useState('');
 const [symbols,setSymbols]=useState('AAPL,MSFT,SPY'),[start,setStart]=useState('2022-01-01'),[end,setEnd]=useState('2025-12-31');
 const [strategy,setStrategy]=useState('momentum'),[validate,setValidate]=useState(false),[maxPositions,setMaxPositions]=useState(5);
 const [busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');

 async function readDataset(event){
  setDataset(null);
  setError('');
  try{
   const file=event.target.files?.[0];
   if(!file)return;
   if(file.size>1600000)throw Error('Dataset is too large');
   setDataset(JSON.parse(await file.text()));
  }catch(error){setError(error.message)}
 }

 async function run(){
  setBusy(true);
  setError('');
  setResult(null);
  const body={
   ...(importing?{dataset}:{symbols:symbols.split(',').map(s=>s.trim()).filter(Boolean),start,end,benchmarkSymbol:'SPY'}),
   strategies:[strategy],capital:100000,costBps:10,maxPositions,validate,
   execution:{spreadBps:spread,commission,participation:volume===''?null:Number(volume)/100}
  };
  try{
   const response=await fetch('/api/portfolio-backtest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
   const data=await response.json();
   if(!response.ok)throw Error(data.error);
   setResult(data);
  }catch(error){setError(error.message)}finally{setBusy(false)}
 }

 return <main>
  <a href={offline?'/':'/batches'}>{offline?'← Research home':'← Batch research'}</a>
  <h1>Shared-capital portfolio</h1>
  <p className="muted">Models a $100,000 portfolio with a 10% entry allocation, a 20% cash reserve, and 10 bps slippage per side. Imported raw datasets can include splits and cash dividends.</p>
  <section className="panel">
   {!offline&&<label>Dataset<select value={importing?'import':'iex'} onChange={event=>setImporting(event.target.value==='import')}>
    <option value="iex">Hosted IEX history</option><option value="import">Import point-in-time dataset</option>
   </select></label>}
   {importing?<label>Research dataset JSON<input type="file" accept=".json,application/json" onChange={readDataset}/></label>:<>
    <label>Symbols (up to eight)<input value={symbols} onChange={event=>setSymbols(event.target.value)}/></label>
    <div className="fields">
     <label>Start including warmup<input type="date" value={start} onChange={event=>setStart(event.target.value)}/></label>
     <label>End<input type="date" value={end} onChange={event=>setEnd(event.target.value)}/></label>
    </div>
   </>}
   <div className="fields">
    <label>Strategy<select value={strategy} onChange={event=>setStrategy(event.target.value)}>
     {strategySpecs.filter(s=>s.id!=='benchmark').map(s=><option value={s.id} key={s.id}>{s.id}</option>)}
    </select></label>
    <label>Maximum positions<input type="number" min="1" max="8" value={maxPositions} onChange={event=>setMaxPositions(+event.target.value)}/></label>
    <label>Full spread (bps)<input type="number" min="0" max="200" value={spread} onChange={event=>setSpread(+event.target.value)}/></label>
    <label>Commission per fill ($)<input type="number" min="0" max="100" step="0.01" value={commission} onChange={event=>setCommission(+event.target.value)}/></label>
    <label>Previous-session volume cap (%)<input type="number" min="0.01" max="100" step="0.01" value={volume} onChange={event=>setVolume(event.target.value)}/></label>
   </div>
   <label style={{display:'flex',alignItems:'center',gap:8}}><input style={{width:'auto',margin:0}} type="checkbox" checked={validate} onChange={event=>setValidate(event.target.checked)}/>Fixed-rule chronological validation (at least 441 sessions)</label>
   <p><button disabled={busy||(importing&&!dataset)} onClick={run}>{busy?'Running…':'Simulate portfolio'}</button></p>
   {error&&<p role="alert">{error}</p>}
  </section>
  {result&&<PortfolioResult result={result}/>}
 </main>;
}

function PortfolioResult({result}){
 const {run,metrics,validation,orderCount}=result.results[0];
 const values=run.equity.map(point=>point.value),min=Math.min(...values),max=Math.max(...values);
 const points=values.map((value,index)=>[index/Math.max(1,values.length-1)*780,190-(value-min)/(max-min||1)*170].join(',')).join(' ');
 return <>
  <div className="metrics">{[['Return %',metrics.returnPct],['Sharpe',metrics.sharpe],['Drawdown %',metrics.maxDrawdownPct],['Ending cash',run.cash]].map(([key,value])=>
   <section className="panel" key={key}><small>{key}</small><h2>{fmt(value)}</h2></section>
  )}</div>
  <section className="panel">
   <h2>Portfolio equity</h2>
   <p className="muted">{result.source.source}{result.source.calendar&&<> · {result.source.calendar} · Dataset as of {result.source.asOf.slice(0,10)}</>}</p>
   <svg viewBox="0 0 800 210" role="img" aria-label="Simulated portfolio equity"><polyline points={points} transform="translate(10 0)" fill="none" stroke="#70b9a5" strokeWidth="2.5"/></svg>
   <p>{orderCount} next-open attempts · {run.trades.length} fills · {run.openPositions.length} open positions</p>
   <p>Ending exposure {(run.equity.at(-1).exposure*100).toFixed(1)}% · {run.costBps} bps slippage · {run.execution.spreadBps} bps spread · {fmt(run.execution.commission)} commission</p>
   {result.id&&<a href={'/api/batches?id='+result.id} download>Export saved run</a>}
  </section>
  {validation&&<section className="panel">
   <h2>Chronological validation</h2><p>{validation.policy}</p>
   <table><thead><tr><th>Window</th><th>Return %</th><th>Sharpe</th></tr></thead><tbody>
    {[...validation.validation,validation.holdout].map((v,i)=><tr key={i}><td>{i===validation.validation.length?'Holdout':'Validation '+(i+1)}</td><td>{fmt(v.metrics.returnPct)}</td><td>{fmt(v.metrics.sharpe)}</td></tr>)}
   </tbody></table>
  </section>}
  <section className="panel">
   <h2>Trade journal</h2><div className="scroll"><table>
    <thead><tr>{['Date','Symbol','Side','Shares','Price','Cash'].map(key=><th key={key}>{key}</th>)}</tr></thead>
    <tbody>{run.trades.map((t,i)=><tr key={i}><td>{t.date}</td><td>{t.symbol}</td><td>{t.side}</td><td>{t.shares}</td><td>{fmt(t.price)}</td><td>{fmt(t.cash)}</td></tr>)}</tbody>
   </table></div>
  </section>
  {run.corporateActions.length>0&&<section className="panel">
   <h2>Corporate actions</h2>{run.corporateActions.map(a=><p key={a.securityId+':'+a.actionId+':'+a.type}>{a.date} · {a.securityId} · {a.type} · {a.amount??a.before+' → '+a.after}</p>)}
  </section>}
 </>;
}
