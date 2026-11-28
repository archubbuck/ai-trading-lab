const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
export function analytics(run,control){
 const values=[run.capital,...run.equity.map(e=>e.value)];
 const returns=values.slice(1).map((v,i)=>v/values[i]-1);
 const n=returns.length, avg=mean(returns), variance=mean(returns.map(x=>(x-avg)**2));
 const downside=Math.sqrt(mean(returns.map(x=>Math.min(0,x)**2)));
 const buys=new Map();const realized=[];let turnover=0;
 for(const t of run.trades){turnover+=t.shares*t.price;const key=t.securityId??t.symbol??'single';if(t.side==='BUY')buys.set(key,t);else if(Number.isFinite(t.realizedPnl)){realized.push(t.realizedPnl)}else if(buys.has(key)){const buy=buys.get(key);realized.push(t.shares*(t.price-buy.price));buys.delete(key);}}
 const gains=realized.reduce((s,x)=>s+Math.max(x,0),0),losses=realized.reduce((s,x)=>s+Math.max(-x,0),0);
 const comparable=!!(n&&control&&control.equity.length===run.equity.length&&control.equity.every((e,i)=>e.date===run.equity[i].date));
 const b=comparable?[control.capital,...control.equity.map(e=>e.value)]:null;
 let beta=null,alpha=null;
 if(b){
  const br=b.slice(1).map((v,i)=>v/b[i]-1),bm=mean(br),bv=mean(br.map(x=>(x-bm)**2));
  if(bv>0){beta=mean(returns.map((x,i)=>(x-avg)*(br[i]-bm)))/bv;alpha=(avg-beta*bm)*252*100}
 }
 return {returnPct:run.returnPct,cagrPct:n?((run.final/run.capital)**(252/n)-1)*100:null,sharpe:variance>0?avg/Math.sqrt(variance)*Math.sqrt(252):null,sortino:downside>0?avg/downside*Math.sqrt(252):null,maxDrawdownPct:run.maxDrawdownPct,profitFactor:losses>0?gains/losses:null,expectancy:realized.length?mean(realized):null,closedTrades:realized.length,turnoverPct:turnover/run.capital*100,
  commission:run.trades.reduce((sum,t)=>sum+(t.commission??0),0),
  averageExposurePct:n&&run.equity.every(point=>Number.isFinite(point.exposure))?100*mean(run.equity.map(point=>point.exposure)):null,
  beta,alphaPct:alpha,benchmarkReturnPct:comparable?control.returnPct:null,excessReturnPct:comparable?run.returnPct-control.returnPct:null};
}
