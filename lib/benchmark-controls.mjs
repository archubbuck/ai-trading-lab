import {analytics} from './analytics.mjs';
import {simulatePortfolio} from './portfolio-engine.mjs';

function benchmarkRun(run,bars,money,weightAt){
 const {capital,execution,costBps}=run;
 const rate=(costBps+execution.spreadBps/2)/10000,fee=money.of(execution.commission);
 if(bars.some(bar=>money.number(money.of(bar.open*(1-rate)))<=0))return null;
 let cash=money.of(capital),shares=0,peak=capital,drawdown=0;
 const trades=[];
 const equity=bars.map((bar,index)=>{
  const weight=index>0?weightAt(index):null;
  if(weight!==null){
   const current=money.number(cash)+shares*bar.open;
   const buyPrice=money.of(bar.open*(1+rate)),sellPrice=money.of(bar.open*(1-rate));
   const target=Math.max(0,Math.floor(current*weight/money.number(buyPrice)));
   const affordable=Math.max(0,Math.floor((money.number(cash)-money.number(fee))/money.number(buyPrice)));
   const delta=target>shares?Math.min(target-shares,affordable):target-shares;
   const price=delta>0?buyPrice:sellPrice;
   if(delta){
    const gross=money.times(price,Math.abs(delta));
    const next=delta>0?money.sub(cash,money.add(gross,fee)):money.add(cash,money.sub(gross,fee));
    if(money.number(next)>=0){
     cash=next;shares+=delta;
     trades.push({date:bar.date,side:delta>0?'BUY':'SELL',shares:Math.abs(delta),price:money.number(price),commission:money.number(fee)});
    }
   }
  }
  const value=money.number(money.add(cash,money.times(money.of(bar.close),shares)));
  peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);
  return {date:bar.date,value,exposure:value?(value-money.number(cash))/value:0};
 });
 const final=equity.at(-1).value;
 return {capital,final,returnPct:100*(final/capital-1),maxDrawdownPct:100*drawdown,equity,trades};
}

export function portfolioComparison(run,settings,{money,random,seed,benchmarkLabel,benchmarkBasis},abort){
 abort?.throwIfAborted();
 const start=settings.startIndex??200,end=settings.endIndex??settings.benchmark.length;
 const bars=settings.benchmark.slice(start,end);
 if(bars.length!==run.equity.length||bars.some((bar,i)=>bar.date!==run.equity[i].date))throw Error('Unmatched control sessions');
 const fullyInvested=benchmarkRun(run,bars,money,index=>index===1?1:null);
 const equalExposure=benchmarkRun(run,bars,money,index=>run.equity[index-1].exposure);
 const cash={capital:run.capital,final:run.capital,returnPct:0,maxDrawdownPct:0,trades:[],
  equity:bars.map(bar=>({date:bar.date,value:run.capital,exposure:0}))};
 const rng=random(seed);
 let seeded=null;
 try{
  seeded=simulatePortfolio(settings,money,abort,{
   action:({holding})=>holding?(rng()<.2?'sell':'hold'):(rng()<.35?'buy':'hold'),
   score:()=>rng()
  });
 }catch(error){if(abort?.aborted)throw error}
 const controls=[
  {id:'benchmark',label:benchmarkLabel,basis:benchmarkBasis,assumption:'Buys at the first eligible next open and then holds. Reference series uses modeled slippage, spread and commission without a benchmark liquidity cap.',run:fullyInvested},
  {id:'equal-exposure',label:'Exposure-matched '+benchmarkLabel,basis:benchmarkBasis,assumption:'Targets the strategy’s previous close exposure at the next open. Whole shares and costs can cause drift.',run:equalExposure},
  {id:'cash',label:'Cash',basis:'no interest',assumption:'Uninvested cash with a zero interest rate.',run:cash},
  {id:'random',label:'Seeded random',basis:'same securities and execution rules',assumption:'Seed '+seed+'. Buy probability 35%, exit probability 20%. Uses the same universe, constraints and costs.',run:seeded}
 ];
 return {metrics:analytics(run,fullyInvested),controls:controls.map(({run:comparison,...control})=>comparison?({
  ...control,equity:comparison.equity.map(({date,value,exposure})=>({date,value,exposure})),
  returnPct:comparison.returnPct,excessPct:run.returnPct-comparison.returnPct,
  commission:comparison.trades.reduce((sum,fill)=>sum+(fill.commission??0),0),
  averageExposurePct:comparison.equity.reduce((sum,point)=>sum+point.exposure,0)/comparison.equity.length*100
 }):{...control,reason:'The control could not be valued on the supplied data.',equity:[],returnPct:null,excessPct:null,commission:null,averageExposurePct:null})};
}
