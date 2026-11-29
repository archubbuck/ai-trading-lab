import {strategyVersion,strategySpecs} from './strategy-specs.mjs';
import {signal,validateBars,validateStrategyBars} from './engine.mjs';
import {earningsSurprise,filingProfitability} from './point-in-time-inputs.mjs';
import {researchUniverse} from './research-universe.mjs';
import {rankPortfolio,validateRankedUniverse} from './portfolio-ranking.mjs';

export function executionPolicy(input={}){
 const {spreadBps=0,commission=0,participation=null}=input;
 if(!Number.isFinite(spreadBps)||spreadBps<0||spreadBps>200||
   !Number.isFinite(commission)||commission<0||commission>100||
   (participation!==null&&(!Number.isFinite(participation)||participation<=0||participation>1)))throw Error('Invalid execution assumptions');
 return {spreadBps,commission,participation};
}

// Decisions use completed closes, with one next-open attempt per order.
export function simulatePortfolio({assets,benchmark,dataset,strategy='momentum',capital=100000,costBps=10,maxPositions=5,allocation=.1,cashReserve=.2,startIndex=200,endIndex,execution},money,abort,control){
 const universe=dataset?researchUniverse(dataset):null;
 if(universe){assets=universe.assets;benchmark=dataset.benchmark}
 validateBars(benchmark);
 const names=Object.keys(assets).sort();
 const spec=strategySpecs.find(s=>s.id===strategy&&s.id!=='benchmark');
 const input=spec?.requiredEvidence;
 const ranked=spec?.scope==='portfolio'&&!input;
 if(!names.length||names.length>8||!spec||!Number.isFinite(capital)||capital<100||capital>1e8||!Number.isFinite(costBps)||costBps<0||costBps>100||!Number.isInteger(maxPositions)||maxPositions<1||maxPositions>8||!Number.isFinite(allocation)||allocation<=0||allocation>1||!Number.isFinite(cashReserve)||cashReserve<0||cashReserve>=1)throw Error('Invalid portfolio configuration');
 if(!universe)for(const name of names){
  const bars=validateBars(assets[name]);
  validateStrategyBars(strategy,bars);
  if(bars.length!==benchmark.length||bars.some((b,i)=>b.date!==benchmark[i].date))throw Error('Portfolio requires identical session calendars');
 }
 const end=endIndex??benchmark.length;
 if(!Number.isInteger(startIndex)||!Number.isInteger(end)||startIndex<200||end>benchmark.length||end<=startIndex)throw Error('Invalid simulation window');
 if(ranked&&!universe)validateRankedUniverse(strategy,names);
 if(ranked&&names.length<2)throw Error('Portfolio ranking requires at least two securities');
 const records=new Map(input?(dataset?.securities??[]).map(security=>[security.id,security[input]??[]]):[]);
 if(input&&!Array.from(records.values()).some(series=>series.length))throw Error('Strategy requires imported point-in-time evidence');
 const missingEvidence=new Set();
 const policy=executionPolicy(execution);
 const rate=(costBps+policy.spreadBps/2)/10000;
 let cash=money.of(capital),peak=capital,drawdown=0,pending=[],receivables=[];
 const positions=new Map(),trades=[],equity=[],orders=[],corporateActions=[];
 const ticker=(id,date)=>universe?universe.symbol(id,date)??id:id;
 const accrued=()=>receivables.reduce((sum,p)=>money.add(sum,p.amount),money.of(0));
 const valueAt=(i,field)=>{
  let value=money.add(cash,accrued());
  for(const [id,p] of positions){
   const bar=assets[id][i];
   if(!bar)throw Error('Held security has no executable or valuation bar');
   value=money.add(value,money.times(money.of(bar[field]),p.shares));
  }
  return money.number(value);
 };
 for(let i=startIndex;i<end;i++){
  abort?.throwIfAborted();
  const date=benchmark[i].date,prev=benchmark[i-1].date;
  if(universe){
   for(const [id,position] of positions){
    const events=universe.actions(id,date);
    for(const action of events){
     if(action.type==='split'){
      const shares=position.shares*action.numerator/action.denominator;
      if(!Number.isSafeInteger(shares)||shares<1)throw Error('Fractional split entitlement requires sourced cash-in-lieu');
      corporateActions.push({date,securityId:id,actionId:action.id,type:'split',before:position.shares,after:shares});
      position.shares=shares;
     }else{
      const amount=money.of(position.shares*action.amount);
      receivables.push({id,actionId:action.id,payOn:action.payOn,amount});
      corporateActions.push({date,securityId:id,actionId:action.id,type:'dividend-accrued',amount:money.number(amount)});
     }
    }
   }
   receivables=receivables.filter(p=>{
    if(p.payOn>date)return true;
    cash=money.add(cash,p.amount);
    corporateActions.push({date,securityId:p.id,actionId:p.actionId,type:'dividend-paid',amount:money.number(p.amount)});
    return false;
   });
  }
  for(const {id,side,sourceRef} of pending){
   const symbol=ticker(id,date),p=positions.get(id),bar=assets[id][i];
   const order={date,decisionDate:prev,securityId:id,symbol,side,status:'cancelled',requested:0,filled:0,...(sourceRef?{sourceRef}:{})};
   orders.push(order);
   if(!bar||(side==='SELL'&&!p)||(side==='BUY'&&(p||positions.size>=maxPositions||universe&&!universe.eligible(id,date,prev)))){
    order.reason='not-executable';continue;
   }
   const price=money.of(bar.open*(side==='BUY'?1+rate:1-rate)),unit=money.number(price);
   const previousVolume=assets[id][i-1]?.volume;
   const limit=policy.participation===null?Infinity:Number.isSafeInteger(previousVolume)&&previousVolume>=0?Math.floor(previousVolume*policy.participation):0;
   if(unit<=0){order.reason='invalid-rounded-price';continue}
   let requested=p?.shares,requiredReserve=0;
   const commission=money.of(policy.commission);
   if(side==='BUY'){
    const openEquity=valueAt(i,'open');
    requiredReserve=openEquity*cashReserve;
    const available=Math.min(openEquity*allocation,money.number(cash)-requiredReserve);
    requested=Math.max(0,Math.floor((available-money.number(commission))/unit));
   }
   order.requested=requested;
   const shares=Math.min(requested,limit);
   if(shares<1){order.reason=limit===0?'liquidity-unavailable':'insufficient-cash';continue}
   const notional=money.times(price,shares);
   let realizedPnl=null;
   if(side==='BUY'){
    const debit=money.add(notional,commission);
    const remaining=money.sub(cash,debit);
    if(money.number(remaining)<requiredReserve-1e-8){order.reason='cash-reserve';continue}
    cash=remaining;
    positions.set(id,{shares,basis:debit,age:0});
   }else{
    const proceeds=money.sub(notional,commission);
    if(money.number(proceeds)<0){order.reason='commission-exceeds-proceeds';continue}
    const basis=shares===p.shares?p.basis:money.of(money.number(p.basis)*shares/p.shares);
    realizedPnl=money.number(money.sub(proceeds,basis));
    cash=money.add(cash,proceeds);
    p.shares-=shares;
    p.basis=money.sub(p.basis,basis);
    if(!p.shares)positions.delete(id);
   }
   order.filled=shares;
   order.status=shares===requested?'filled':'partial';
   trades.push({date,symbol,securityId:id,side,shares,price:unit,cash:money.number(cash),commission:money.number(commission),realizedPnl,...(sourceRef?{sourceRef}:{})});
  }
  const value=valueAt(i,'close'),cashValue=money.number(cash),dividendReceivable=money.number(accrued());
  peak=Math.max(peak,value);drawdown=Math.max(drawdown,1-value/peak);
  equity.push({date,value,cash:cashValue,exposure:value?(value-cashValue-dividendReceivable)/value:0,positions:positions.size,dividendReceivable});
  const sells=[],buys=[];
  const bench=benchmark.slice(0,i+1);
  if(ranked&&!control){
   const eligible=names.filter(id=>!universe||universe.eligible(id,date)).map(id=>({
    id,bars:universe?universe.history(id,i):assets[id].slice(0,i+1),
    symbol:ticker(id,date)
   })).filter(item=>item.bars.length>=200);
   if(eligible.length>=2)validateRankedUniverse(strategy,eligible.map(item=>item.symbol));
   const selection=rankPortfolio(spec,eligible,bench,maxPositions);
   const chosen=new Set(selection.map(item=>item.id));
   for(const id of positions.keys()){
    if(!chosen.has(id))sells.push({id,side:'SELL'});
   }
   pending=[...sells,...selection.filter(({id})=>!positions.has(id)).map(({id})=>({id,side:'BUY'}))];
   continue;
  }
  for(const id of names){
   const p=positions.get(id);
   const bars=universe?universe.history(id,i):assets[id].slice(0,i+1);
   const eligible=!universe||universe.eligible(id,date);
   let observation;
   let action='hold';
   if(bars.length>=200){
    if(control)action=control.action({holding:!!p,age:p?.age??0});
    else if(input==='filingFacts'){
     observation=filingProfitability(records.get(id),dataset.sessions[i-1].close,spec.parameters.maxAgeDays);
     if(!observation&&eligible)missingEvidence.add(id);
     const positive=observation&&observation.score>=spec.parameters.minimumProfitability;
     action=p?(positive?'hold':'sell'):(positive?'buy':'hold');
    }else if(input==='earningsReleases'){
     observation=earningsSurprise(records.get(id),dataset.sessions[i-1].close,dataset.sessions[i].close);
     if(!records.get(id).length&&eligible)missingEvidence.add(id);
     action=p?(p.age>=spec.parameters.holdingSessions-1?'sell':'hold'):
      (observation&&observation.score+1e-10>=spec.parameters.minimumSurpriseEps?'buy':'hold');
    }else action=signal(strategy,bars,bench,!!p,p?.age??0);
   }
   if(p&&(action==='sell'||!eligible))sells.push({id,side:'SELL',sourceRef:observation?.sourceRef});
   if(action==='buy'&&!p&&eligible){
    const score=control?control.score():observation?.score??(bars.at(-1).close/bars.at(-21).close-1);
    buys.push({id,side:'BUY',score,sourceRef:observation?.sourceRef});
   }
   if(p)p.age++;
  }
  pending=[...sells,...buys.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id))];
 }
 const final=equity.at(-1).value,date=equity.at(-1).date;
 return {strategy,strategyVersion:strategyVersion(strategy),capital,final,returnPct:(final/capital-1)*100,maxDrawdownPct:drawdown*100,
  orders,trades,equity,corporateActions,cash:money.number(cash),openPositions:[...positions].map(([id,p])=>({symbol:ticker(id,date),shares:p.shares})),
  costBps,execution:policy,allocation,cashReserve,maxPositions,mode:'shared capital',ranking:(ranked||input)&&!control?spec.name:'20-session trailing return',
  ...(input&&!control?{missingEvidence:[...missingEvidence].sort()}:{})};
}
