'use client';
import {useEffect,useRef} from 'react';

const percent=(value,base)=>(Number(value)/Number(base)-1)*100;
const usd=minor=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(minor)/100);
const stamp=value=>new Date(value).toLocaleString();

export default function EquityHistory({valuations,status}){
 const canvas=useRef(null);
 useEffect(()=>{
  if(valuations.length<2)return;
  const context=canvas.current?.getContext('2d');
  if(!context)return;
  const start=valuations.findIndex(p=>p.benchmark_minor!==null);
  const points=start>=0&&start<valuations.length-1?valuations.slice(start):valuations;
  const first=points[0];
  const equity=points.map(p=>percent(p.equity_minor,first.equity_minor));
  const benchmark=first.benchmark_minor?points.map(p=>p.benchmark_minor===null?null:percent(p.benchmark_minor,first.benchmark_minor)):[];
  const values=[0,...equity,...benchmark.filter(x=>x!==null)];
  const floor=Math.min(...values),ceiling=Math.max(...values),range=ceiling-floor||1;
  const times=points.map(p=>Date.parse(p.observed_at)),span=times.at(-1)-times[0]||1;
  const position=index=>16+(times[index]-times[0])/span*688;
  const height=value=>144-(value-floor)/range*128;
  context.clearRect(0,0,720,160);
  context.lineWidth=2;
  for(const [series,color] of [[equity,'#70b9a5'],[benchmark,'#d2a868']]){
   context.beginPath();
   context.strokeStyle=color;
   let connected=false;
   for(const [index,value] of series.entries()){
    if(value===null){connected=false;continue}
    if(connected)context.lineTo(position(index),height(value));
    else context.moveTo(position(index),height(value));
    connected=true;
   }
   context.stroke();
  }
 },[valuations]);

 if(!valuations.length)return <section className="panel"><h2>Equity history</h2><p>Refresh the risk mark during an exchange session to record the first valuation.</p></section>;
 const latest=valuations.at(-1);
 const first=valuations.find(p=>p.benchmark_minor!==null);
 const matchedEnd=valuations.findLast(p=>p.benchmark_minor!==null);
 const comparison=first&&first!==matchedEnd;
 const labels={current:'Latest sampled valuation',stale:'Stale quotes', 'holdings-changed':'Holdings changed since this valuation','session-close':'End-of-day valuation'};
 const gross=BigInt(latest.equity_minor)-BigInt(latest.cash_minor);
 const invested=(100*Number(gross)/Number(latest.equity_minor)).toFixed(1);
 return <section className="panel">
  <h2>Equity and exposure</h2>
  <p role="status">{labels[status]} · {stamp(latest.observed_at)} · {usd(latest.equity_minor)} equity · {usd(gross)} invested ({invested}%)</p>
  <p className="muted">{latest.price_source?'End-of-day prices use the last available raw IEX minute bars within the final 30 minutes of the session.':'Intraday prices use IEX quote midpoints.'} Cash and positions below reflect the current ledger.</p>
  {valuations.length>1&&<canvas ref={canvas} width={720} height={160} style={{width:'100%',height:'auto'}} role="img" aria-label="Sampled equity return and SPY price return when available"/>}
  {comparison?<p>{stamp(first.observed_at)} – {stamp(matchedEnd.observed_at)} · Portfolio {percent(matchedEnd.equity_minor,first.equity_minor).toFixed(2)}% · SPY {percent(matchedEnd.benchmark_minor,first.benchmark_minor).toFixed(2)}% price return</p>:<p>SPY comparison requires two matched price samples.</p>}
  {latest.positions.length>0&&<table><thead><tr><th>Sampled holding</th><th>Market value</th><th>Weight</th><th>Price time</th></tr></thead><tbody>
   {latest.positions.map(position=><tr key={position.symbol}><td>{position.symbol}</td><td>{usd(position.valueMinor)}</td><td>{(100*Number(position.valueMinor)/Number(latest.equity_minor)).toFixed(1)}%</td><td>{stamp(position.quoteAt)}</td></tr>)}
  </tbody></table>}
 </section>
}
