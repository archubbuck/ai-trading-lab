import {strategyVersion,strategySpecs} from './strategy-specs.mjs';
import {signal,validateBars} from './engine.mjs';
// All decisions use completed closes; fills use the following open. No brokerage calls.
export function simulatePortfolio({assets,benchmark,strategy='momentum',capital=100000,costBps=10,maxPositions=5,allocation=.1,cashReserve=.2,startIndex=200,endIndex},money,abort){
 validateBars(benchmark);
 const names=Object.keys(assets).sort();
 if(!names.length||names.length>8||!strategySpecs.some(s=>s.id===strategy&&s.id!=='benchmark')||!Number.isFinite(capital)||capital<100||capital>1e8||!Number.isFinite(costBps)||costBps<0||costBps>100||!Number.isInteger(maxPositions)||maxPositions<1||maxPositions>8||!Number.isFinite(allocation)||allocation<=0||allocation>1||!Number.isFinite(cashReserve)||cashReserve<0||cashReserve>=1)throw Error('Invalid portfolio configuration');
 for(const name of names){const bars=validateBars(assets[name]);if(bars.length!==benchmark.length||bars.some((b,i)=>b.date!==benchmark[i].date))throw Error('Portfolio requires identical session calendars');}
 const end=endIndex??benchmark.length;
 if(!Number.isInteger(startIndex)||!Number.isInteger(end)||startIndex<200||end>benchmark.length||end<=startIndex)throw Error('Invalid simulation window');
 let cash=money.of(capital),peak=capital,drawdown=0,pending={sell:[],buy:[]};
 const positions=new Map(),trades=[],equity=[];
 const rate=costBps/10000;
 const valueAt=(i,field)=>{let value=cash;for(const [symbol,p] of positions)value=money.add(value,money.times(money.of(assets[symbol][i][field]),p.shares));return money.number(value)};
 for(let i=startIndex;i<end;i++){
  abort?.throwIfAborted();
  for(const symbol of pending.sell){const p=positions.get(symbol);if(!p)continue;const price=money.of(assets[symbol][i].open*(1-rate));cash=money.add(cash,money.times(price,p.shares));trades.push({date:benchmark[i].date,symbol,side:'SELL',shares:p.shares,price:money.number(price),cash:money.number(cash)});positions.delete(symbol);}
  for(const symbol of pending.buy){
   if(positions.has(symbol)||positions.size>=maxPositions)continue;
   const price=money.of(assets[symbol][i].open*(1+rate)),p=money.number(price);
   if(p<=0)continue;
   const openEquity=valueAt(i,'open');
   const available=Math.max(0,money.number(cash)-openEquity*cashReserve);
   let shares=Math.floor(Math.min(openEquity*allocation,available)/p);
   // Rounding must never permit an entry to consume protected cash.
   while(shares>0&&money.number(money.sub(cash,money.times(price,shares)))<openEquity*cashReserve-1e-8)shares--;
   if(shares<1)continue;
   cash=money.sub(cash,money.times(price,shares));positions.set(symbol,{shares,age:0});trades.push({date:benchmark[i].date,symbol,side:'BUY',shares,price:p,cash:money.number(cash)});
  }
  const value=valueAt(i,'close'),cashValue=money.number(cash);
  peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);
  equity.push({date:benchmark[i].date,value,cash:cashValue,exposure:value?(value-cashValue)/value:0,positions:positions.size});
  const sell=[],buy=[];
  const bench=benchmark.slice(0,i+1);
  for(const symbol of names){const p=positions.get(symbol),bars=assets[symbol].slice(0,i+1);const action=signal(strategy,bars,bench,!!p,p?.age??0);if(action==='sell'&&p)sell.push(symbol);if(action==='buy'&&!p){const score=bars.at(-1).close/bars.at(-21).close-1;buy.push({symbol,score});}if(p)p.age++;}
  // Entry candidates ranked by trailing 20-session price return, with stable ticker tie-break.
  pending={sell,buy:buy.sort((a,b)=>b.score-a.score||a.symbol.localeCompare(b.symbol)).map(x=>x.symbol)};
 }
 const final=equity.at(-1).value;
 return {strategy,strategyVersion:strategyVersion(strategy),capital,final,returnPct:(final/capital-1)*100,maxDrawdownPct:drawdown*100,trades,equity,cash:money.number(cash),openPositions:[...positions].map(([symbol,p])=>({symbol,shares:p.shares})),costBps,allocation,cashReserve,maxPositions,mode:'shared capital',ranking:'20-session trailing return'};
}
