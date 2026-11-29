import {strategyVersion,singleAssetSpecs} from './strategy-specs.mjs';
// Pure trading-domain rules. Signals are computed at close and executed at next open.
export const strategies = [
{id:'momentum',name:'Relative strength momentum',description:'20-day return above benchmark; price above 50-day average'},
{id:'trend',name:'Trend breakout',description:'55-day high breakout above 200-day average; 20-day low exit'},
{id:'reversion',name:'Short-term mean reversion',description:'Three down days and RSI(2) below 10 above 200-day average; RSI above 70 exit'},
{id:'benchmark',name:'Buy and hold',description:'Matched-allocation benchmark, buy at first executable open'},...singleAssetSpecs.filter(s=>!['momentum','trend','reversion','benchmark'].includes(s.id)).map(s=>({id:s.id,name:s.name,description:s.entry+'; '+s.exit}))];
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const rsi=a=>{const d=a.slice(1).map((x,i)=>x-a[i]);const g=mean(d.map(x=>Math.max(x,0))),l=mean(d.map(x=>Math.max(-x,0)));return l===0?(g===0?50:100):100-100/(1+g/l)};
export function hasDailyRanges(bars){
 return bars.every(({open,high,low,close})=>Number.isFinite(low)&&Number.isFinite(high)&&
  low>0&&high<=1e6&&low<=Math.min(open,close)&&high>=Math.max(open,close));
}
export function validateStrategyBars(id,bars){
 if(id==='internal-bar-strength'&&!hasDailyRanges(bars))throw Error('Internal bar strength requires valid OHLC bars');
}
export function signal(id,b,bench,holding,age){const c=b.map(x=>x.close),p=c.at(-1);if(id==='benchmark')return holding?'hold':'buy';if(c.length<200)return 'hold';const ma50=mean(c.slice(-50)),ma200=mean(c.slice(-200));if(id==='momentum'){const rel=p/c.at(-21)-bench.at(-1).close/bench.at(-21).close;return holding?(p<ma50||rel<0?'sell':'hold'):(p>ma50&&rel>0?'buy':'hold')};if(id==='trend')return holding?(p<Math.min(...c.slice(-21,-1))?'sell':'hold'):(p>ma200&&p>Math.max(...c.slice(-56,-1))?'buy':'hold');if(id==='reversion'){const r=rsi(c.slice(-3));return holding?(r>70||age>=5?'sell':'hold'):(p>ma200&&c.slice(-4).every((x,i,a)=>i===0||x<a[i-1])&&r<10?'buy':'hold')};const position=(enter,exit)=>holding?(exit?'sell':'hold'):(enter?'buy':'hold');
if(id==='sma-cross')return position(ma50>ma200,ma50<=ma200);
if(id==='dual-momentum'){const a=p/c.at(-127)-1,q=bench.at(-1).close/bench.at(-127).close-1;return position(a>0&&a>q,a<=0||a<=q)}
if(id==='roc'){const v=p/c.at(-61)-1;return position(v>.05,v<=0)}
if(id==='macd'){const ema=(values,n)=>{const k=2/(n+1);let v=values[0];return values.map(x=>v=x*k+v*(1-k))};const fast=ema(c,12),slow=ema(c,26),line=fast.map((v,i)=>v-slow[i]),sig=ema(line,9).at(-1),v=line.at(-1);return position(v>sig&&v>0,v<=sig)}
if(id==='donchian')return position(p>Math.max(...c.slice(-21,-1)),p<Math.min(...c.slice(-11,-1)));
if(id==='bollinger'){const w=c.slice(-20),m=mean(w),sd=Math.sqrt(mean(w.map(x=>(x-m)**2)));return position(p<m-2*sd,p>=m)}
if(id==='rsi-recovery'){const v=rsi(c.slice(-15));return position(v<30,v>55)}
if(id==='regime-trend'){const q=bench.at(-1).close,m=mean(bench.slice(-200).map(x=>x.close));return position(p>ma50&&q>m,p<=ma50||q<=m)}
if(id==='internal-bar-strength'){
 const bar=b.at(-1);
 validateStrategyBars(id,[bar]);
 if(bar.high===bar.low)return 'hold';
 const strength=(bar.close-bar.low)/(bar.high-bar.low);
 return position(strength<=.2,strength>=.8);
}
if(id==='relative-spread-reversion'){
 const ratios=c.slice(-61).map((close,index)=>Math.log(close/bench[bench.length-61+index].close));
 const history=ratios.slice(0,-1),average=mean(history);
 const deviation=Math.sqrt(mean(history.map(value=>(value-average)**2)));
 const difference=ratios.at(-1)-average;
 return position(deviation>1e-12&&difference<=-2*deviation,difference>=0);
}
throw Error('Unknown strategy')}
export function validateBars(b){if(!Array.isArray(b)||b.length<202||b.length>5000)throw Error('Provide 202–5000 daily bars');let last='';for(const x of b){if(!/^\d{4}-\d{2}-\d{2}$/.test(x.date)||!Number.isFinite(Date.parse(x.date))||new Date(x.date).toISOString().slice(0,10)!==x.date||x.date<=last||![x.open,x.close].every(n=>Number.isFinite(n)&&n>0&&n<=1e6))throw Error('Invalid or unordered bars');last=x.date}return b}
export function runBacktest({bars,benchmark,strategy,capital=100000,costBps=10,allocation=.1,cashReserve=.2},money){validateBars(bars);validateBars(benchmark);validateStrategyBars(strategy,bars);if(bars.length!==benchmark.length||bars.some((b,i)=>b.date!==benchmark[i].date))throw Error('Benchmark dates must match');if(!strategies.some(s=>s.id===strategy)||!Number.isFinite(capital)||capital<100||capital>1e8||!Number.isFinite(costBps)||costBps<0||costBps>100||!Number.isFinite(allocation)||allocation<=0||allocation>1||!Number.isFinite(cashReserve)||cashReserve<0||cashReserve>=1)throw Error('Invalid configuration');let cash=money.of(capital),shares=0,age=0,pending='hold',peak=capital,drawdown=0;const trades=[],equity=[];const rate=costBps/10000;for(let i=200;i<bars.length;i++){const b=bars[i];if(pending==='buy'&&!shares){const price=money.of(b.open*(1+rate));const budget=money.number(cash)*Math.min(allocation,1-cashReserve);const qty=Math.floor(budget/money.number(price));if(qty>0){const total=money.times(price,qty);cash=money.sub(cash,total);shares=qty;age=0;trades.push({date:b.date,side:'BUY',shares,price:money.number(price),cash:money.number(cash)})}}else if(pending==='sell'&&shares){const price=money.of(b.open*(1-rate));cash=money.add(cash,money.times(price,shares));trades.push({date:b.date,side:'SELL',shares,price:money.number(price),cash:money.number(cash)});shares=0;age=0}const value=money.number(money.add(cash,money.times(money.of(b.close),shares)));peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);equity.push({date:b.date,value});pending=signal(strategy,bars.slice(0,i+1),benchmark.slice(0,i+1),shares>0,age);if(shares)age++}const final=equity.at(-1).value;const returns=equity.slice(1).map((e,i)=>e.value/equity[i].value-1);const avg=mean(returns),sd=Math.sqrt(mean(returns.map(r=>(r-avg)**2)));return {strategy,strategyVersion:strategyVersion(strategy),capital,final,returnPct:(final/capital-1)*100,maxDrawdownPct:drawdown*100,sharpe:sd?avg/sd*Math.sqrt(252):null,trades,equity,openShares:shares,cash:money.number(cash),costBps,allocation,cashReserve}}
