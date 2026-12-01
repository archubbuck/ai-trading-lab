'use client';
import {useState} from 'react';
import {strategySpecs} from '../../lib/strategy-specs.mjs';

const fmt=value=>value==null?'N/A':value.toFixed(2);

export default function PortfolioClient({offline}){
 const [seed,setSeed]=useState(42);
 const [dataset,setDataset]=useState(null);
 const [importing,setImporting]=useState(offline);
 const [spread,setSpread]=useState(0),[commission,setCommission]=useState(0),[volume,setVolume]=useState('');
 const [symbols,setSymbols]=useState('AAPL,MSFT,SPY'),[start,setStart]=useState('2022-01-01'),[end,setEnd]=useState('2025-12-31');
 const [strategy,setStrategy]=useState('momentum'),[validate,setValidate]=useState(false),[maxPositions,setMaxPositions]=useState(5);
 const [allocation,setAllocation]=useState(10),[reserve,setReserve]=useState(20);
 const [busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');
 const [queued,setQueued]=useState(null);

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

 async function run({queue=false,replayId}={}){
  setBusy(true);
  setError('');
  setQueued(null);
  if(!queue)setResult(null);
  const body={
   ...(importing?{dataset}:{symbols:symbols.split(',').map(s=>s.trim()).filter(Boolean),start,end,benchmarkSymbol:'SPY'}),
   strategies:[strategy],capital:100000,costBps:10,maxPositions,validate,seed,allocation:allocation/100,cashReserve:reserve/100,
   execution:{spreadBps:spread,commission,participation:volume===''?null:Number(volume)/100}
  };
  try{
   const payload=queue?{...(replayId?{replayId}:body),kind:'portfolio',requestId:crypto.randomUUID()}:body;
   const response=await fetch(queue?'/api/research-jobs':'/api/portfolio-backtest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
   const data=await response.json();
   if(!response.ok)throw Error(data.error);
   if(queue)setQueued(data);
   else setResult(data);
  }catch(error){setError(error.message)}finally{setBusy(false)}
 }

 return <main>
  <a href={offline?'/backtests':'/batches'}>{offline?'← Research home':'← Batch research'}</a>
  <h1>Shared-capital portfolio</h1>
  <p className="muted">Models a $100,000 portfolio with 10 bps slippage per side. Imported raw datasets can include splits and cash dividends.</p>
  <section className="panel">
   {!offline&&<label>Dataset<select value={importing?'import':'iex'} onChange={event=>{
    const useImport=event.target.value==='import';
    setImporting(useImport);
    if(!useImport&&strategySpecs.find(spec=>spec.id===strategy)?.requiredEvidence)setStrategy('momentum');
   }}>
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
     {strategySpecs.filter(s=>s.id!=='benchmark'&&(importing||!s.requiredEvidence)).map(s=><option value={s.id} key={s.id}>{s.id}</option>)}
    </select></label>
    <label>Maximum positions<input type="number" min="1" max="8" value={maxPositions} onChange={event=>setMaxPositions(+event.target.value)}/></label>
    <label>Maximum entry allocation (%)<input type="number" min="0.01" max="100" step="0.01" value={allocation} onChange={event=>setAllocation(+event.target.value)}/></label>
    <label>Cash reserve (%)<input type="number" min="0" max="99.99" step="0.01" value={reserve} onChange={event=>setReserve(+event.target.value)}/></label>
    <label>Full spread (bps)<input type="number" min="0" max="200" value={spread} onChange={event=>setSpread(+event.target.value)}/></label>
    <label>Commission per fill ($)<input type="number" min="0" max="100" step="0.01" value={commission} onChange={event=>setCommission(+event.target.value)}/></label>
    <label>Control seed<input type="number" min="1" max="4294967295" step="1" value={seed} onChange={event=>setSeed(+event.target.value)}/></label>
    <label>Previous-session volume cap (%)<input type="number" min="0.01" max="100" step="0.01" value={volume} onChange={event=>setVolume(event.target.value)}/></label>
   </div>
   <label style={{display:'flex',alignItems:'center',gap:8}}><input style={{width:'auto',margin:0}} type="checkbox" checked={validate} onChange={event=>setValidate(event.target.checked)}/>Fixed-rule chronological validation (at least 441 sessions)</label>
   <p><button disabled={busy||(importing&&!dataset)} onClick={()=>run()}>{busy?'Submitting…':'Simulate portfolio'}</button>
    {!offline&&!validate&&<> <button disabled={busy||(importing&&!dataset)} onClick={()=>run({queue:true})}>Queue portfolio</button></>}
   </p>
   {queued&&<p role="status">Portfolio queued. <a href={'/research-jobs?job='+queued.id}>View job and advance</a></p>}
   {error&&<p role="alert">{error}</p>}
  </section>
  {result?.results.length>0&&<PortfolioResult result={result} replay={result.id&&!result.experiment?()=>run({queue:true,replayId:result.id}):null} busy={busy}/>}
  {result?.experiment&&<Experiment result={result}/>}
 </main>;
}

function PortfolioResult({result,replay,busy}){
 const shown=result.results.find(item=>item.strategy===result.experiment?.selected)??result.results[0];
 const {run,metrics,orderCount,tradeCount,controls}=shown;
 const series=[{label:'Strategy',equity:run.equity},...controls.filter(control=>control.equity.length)];
 const values=series.flatMap(item=>item.equity.map(point=>point.value));
 const low=Math.min(...values),high=Math.max(...values);
 const line=(points,key,min,max)=>points.map((p,i)=>[i/Math.max(1,points.length-1)*780,190-(p[key]-min)/(max-min||1)*170].join(',')).join(' ');
 const colors=['#70b9a5','#d2a868','#9a9ddc','#b6c8ce','#db86a0'];
 return <>
  <div className="metrics">{[['Return %',metrics.returnPct],['Sharpe',metrics.sharpe],['Drawdown %',metrics.maxDrawdownPct],['Ending cash',run.cash]].map(([key,value])=>
   <section className="panel" key={key}><small>{key}</small><h2>{fmt(value)}</h2></section>
  )}</div>
  <section className="panel">
   <h2>{result.experiment?'First validation window':'Portfolio equity'}</h2>
   <p className="muted">{result.source.source}{result.source.calendar&&<> · {result.source.calendar} · Dataset as of {result.source.asOf.slice(0,10)}</>}</p>
   <svg viewBox="0 0 800 210" role="img" aria-label="Simulated portfolio equity"><g transform="translate(10 0)">{series.map((item,i)=><polyline key={item.label} points={line(item.equity,'value',low,high)} fill="none" stroke={colors[i]} strokeWidth="2"/>)}</g></svg>
   {run.missingEvidence?.length>0&&<p>Missing eligible point-in-time evidence for {run.missingEvidence.join(', ')}.</p>}
   <p>{orderCount} next-open attempts · {tradeCount} fills · {run.openPositions.length} open positions</p>
   <p>Ending exposure {(run.equity.at(-1).exposure*100).toFixed(1)}% · {run.costBps} bps slippage · {run.execution.spreadBps} bps spread · {fmt(run.execution.commission)} commission</p>
   {result.id&&<a href={'/api/batches?id='+result.id} download>Export saved run</a>}
   {replay&&<> <button disabled={busy} onClick={replay}>Replay saved inputs</button></>}
  </section>
  <section className="panel">
   <h2>Exposure and benchmark controls</h2>
   <p>{series.map((item,i)=><span key={item.label} style={{color:colors[i],marginRight:14}}>{item.label}</span>)}</p>
   <svg viewBox="0 0 800 210" role="img" aria-label="Invested fraction from zero to one hundred percent">
    <g transform="translate(10 0)">{series.map((item,i)=><polyline key={item.label} points={line(item.equity,'exposure',0,1)} fill="none" stroke={colors[i]} strokeWidth="2"/>)}</g>
   </svg>
   <p>Strategy average exposure {fmt(metrics.averageExposurePct)}% · Commission paid {fmt(metrics.commission)} · Turnover {fmt(metrics.turnoverPct)}%</p>
   <p>CAGR {fmt(metrics.cagrPct)}% · Sortino {fmt(metrics.sortino)} · Profit factor {fmt(metrics.profitFactor)} · Expectancy {fmt(metrics.expectancy)} · Alpha {fmt(metrics.alphaPct)}% · Beta {fmt(metrics.beta)}</p>
   <div className="scroll"><table><thead><tr><th>Control</th><th>Return %</th><th>Strategy excess %</th><th>Average exposure %</th><th>Commission</th></tr></thead><tbody>
    {controls.map(control=><tr key={control.id}><td>{control.label} · {control.basis}<br/><small>{control.reason??control.assumption}</small></td><td>{fmt(control.returnPct)}</td><td>{fmt(control.excessPct)}</td><td>{fmt(control.averageExposurePct)}</td><td>{fmt(control.commission)}</td></tr>)}
   </tbody></table></div>
  </section>
  <section className="panel">
   <h2>Trade journal</h2>{tradeCount>run.trades.length&&<p>Showing the latest {run.trades.length} of {tradeCount} fills.</p>}<div className="scroll"><table>
    <thead><tr>{['Date','Symbol','Side','Shares','Price','Cash'].map(key=><th key={key}>{key}</th>)}</tr></thead>
    <tbody>{run.trades.map((t,i)=><tr key={i}><td>{t.date}</td><td>{t.symbol}{t.sourceRef&&<><br/><small>{t.sourceRef}</small></>}</td><td>{t.side}</td><td>{t.shares}</td><td>{fmt(t.price)}</td><td>{fmt(t.cash)}</td></tr>)}</tbody>
   </table></div>
  </section>
  {run.corporateActions.length>0&&<section className="panel">
   <h2>Corporate actions</h2>{run.corporateActions.map(a=><p key={a.securityId+':'+a.actionId+':'+a.type}>{a.date} · {a.securityId} · {a.type} · {a.amount??a.before+' → '+a.after}</p>)}
  </section>}
 </>;
}

function Experiment({result}){
 const report=result.experiment;
 return <section className="panel">
  <h2>Validation experiment</h2>
  <p>{report.status} · Seed {report.spec.seed} · {report.selected?report.selected+' selected by validation return':'No strategy qualified'}</p>
  <p className="muted">Flat starts for each window. The published holdout is the selected baseline only. Stress scenarios use validation windows.</p>
  {report.holdout&&<p>Holdout {report.holdout.strategy} · {fmt(report.holdout.metrics.returnPct)}% net return · {fmt(report.holdout.metrics.excessReturnPct)}% excess</p>}
  <div className="scroll"><table><thead><tr><th>Strategy or scenario</th><th>Mean validation return %</th><th>Change from baseline</th></tr></thead><tbody>
   {report.candidates.map(item=><tr key={item.strategy}><td>{item.strategy}</td><td>{fmt(item.score)}</td><td>—</td></tr>)}
   {report.sensitivity.map(item=><tr key={item.arm}><td>{item.arm==='spread-stress'?'Wider spread':'Smaller allocation'}</td><td>{fmt(item.returnPct)}</td><td>{fmt(item.differencePct)}</td></tr>)}
  </tbody></table></div>
  {report.failures.map((failure,index)=><p key={index}>{failure.stage} · {failure.strategy??'Experiment'} · {failure.reason==='INSUFFICIENT_SESSIONS'?'Insufficient sessions':'Simulation failed'}</p>)}
  {result.id&&<a href={'/api/batches?id='+result.id} download>Export experiment</a>}
 </section>;
}
