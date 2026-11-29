import {validateBars} from './engine.mjs';
import {normalizePointInTimeInputs} from './point-in-time-inputs.mjs';

const dateOk=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const tickerOk=value=>typeof value==='string'&&/^[A-Z][A-Z0-9.-]{0,9}$/.test(value);
const stableId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(value);
const within=(period,date,known)=>period.from<=date&&period.knownOn<=known&&
 (!period.until||date<period.until||period.endKnownOn>known);

function periods(input,{symbols=false}={}){
 if(!Array.isArray(input)||!input.length||input.length>100)throw Error('Supply a dated history');
 let prior=null;
 return input.map(period=>{
  const {from,until=null,knownOn,endKnownOn=null,symbol}=period;
  if(!dateOk(from)||!dateOk(knownOn)||(symbols&&!tickerOk(symbol))||
    (until!==null&&(!dateOk(until)||until<=from||!dateOk(endKnownOn)||endKnownOn<knownOn))||
    (until===null&&endKnownOn!==null)||(prior&&(!prior.until||prior.until>from)))throw Error('Invalid or overlapping history');
  prior={from,until,knownOn,endKnownOn,...(symbols?{symbol}:{})};
  return prior;
 });
}

function actions(input,dates){
 if(!Array.isArray(input)||input.length>1500)throw Error('Invalid corporate actions');
 const ids=new Set(),splits=new Set();
 const result=input.map(action=>{
  const {id,type,knownOn,date}=action;
  if(!stableId(id)||ids.has(id)||!dates.has(date)||!dateOk(knownOn)||knownOn>date)throw Error('Unverifiable corporate action');
  ids.add(id);
  if(type==='split'){
   const {numerator,denominator}=action;
   if(splits.has(date)||![numerator,denominator].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=10000))throw Error('Invalid or ambiguous stock split');
   splits.add(date);
   return {id,type,knownOn,date,numerator,denominator};
  }
  const {payOn,amount}=action;
  if(type!=='dividend'||!dateOk(payOn)||payOn<date||!Number.isFinite(amount)||amount<=0||amount>10000)throw Error('Unsupported corporate action');
  return {id,type,knownOn,date,payOn,amount};
 });
 if(result.some(event=>event.type==='dividend'&&splits.has(event.date)))throw Error('Simultaneous split and dividend require sourced entitlement units');
 return result;
}

function normalizedBar(bar){
 if(!bar||![bar.open,bar.close].every(n=>Number.isFinite(n)&&n>0&&n<=1e6)||
   !Number.isSafeInteger(bar.volume)||bar.volume<0)throw Error('Invalid raw bar');
 const {high,low}=bar;
 const range=high===undefined&&low===undefined?{}:{high,low};
 if(Object.keys(range).length&&(!Number.isFinite(low)||!Number.isFinite(high)||low<=0||high>1e6||
  low>Math.min(bar.open,bar.close)||high<Math.max(bar.open,bar.close)))throw Error('Invalid raw bar range');
 return {date:bar.date,open:bar.open,close:bar.close,volume:bar.volume,...range};
}

export function normalizeResearchDataset(input,today=new Date().toISOString().slice(0,10)){
 if(input?.version!==1||input.adjustment!=='raw'||!['split','total-return'].includes(input.benchmarkAdjustment)||!tickerOk(input.benchmarkSymbol)||
   !input.provenance||!Array.isArray(input.securities)||!input.securities.length||input.securities.length>8||
   !Array.isArray(input.sessions)||input.sessions.length>5000)throw Error('Version 1 requires raw security bars and a declared benchmark series');
 const {source,calendar,asOf,benchmarkSource}=input.provenance;
 if(input.benchmarkAdjustment==='total-return'&&(typeof benchmarkSource!=='string'||!benchmarkSource.trim()||benchmarkSource.length>240)){
  throw Error('Total-return benchmarks require a named source');
 }
 const asOfTime=Date.parse(asOf);
 if(![source,calendar].every(v=>typeof v==='string'&&v.trim()&&v.length<=240)||
   !Number.isFinite(asOfTime)||new Date(asOfTime).toISOString()!==asOf||asOf.slice(0,10)>today)throw Error('Document dataset and calendar provenance');
 const dates=new Set();
 let last='';
 const sessions=input.sessions.map(session=>{
  const {date,open,close}=session;
  const openTime=Date.parse(open),closeTime=Date.parse(close);
  if(!dateOk(date)||date<=last||date>=today||[0,6].includes(new Date(date).getUTCDay())||
    !Number.isFinite(openTime)||!Number.isFinite(closeTime)||closeTime<=openTime||
    new Date(openTime).toISOString()!==open||new Date(closeTime).toISOString()!==close||
    open.slice(0,10)!==date||close.slice(0,10)!==date||closeTime>asOfTime)throw Error('Invalid or incomplete exchange session');
  dates.add(date);last=date;
  return {date,open,close};
 });
 const benchmark=validateBars(input.benchmark).map(({date,open,close})=>({date,open,close}));
 if(benchmark.length!==sessions.length||benchmark.some((b,i)=>b.date!==sessions[i].date))throw Error('Benchmark must cover the supplied exchange calendar');
 const ids=new Set(),observedSymbols=new Set();
 const securities=input.securities.map(security=>{
  const {id,listedOn,delistedOn=null}=security;
  if(!stableId(id)||ids.has(id)||!dateOk(listedOn)||(delistedOn!==null&&(!dateOk(delistedOn)||delistedOn<=listedOn))||
    !Array.isArray(security.bars)||security.bars.length>sessions.length)throw Error('Invalid listing or security');
  ids.add(id);
  const bars=security.bars.map(normalizedBar);
  let prior='';
  for(const b of bars){
   if(!dates.has(b.date)||b.date<=prior||b.date<listedOn||(delistedOn&&b.date>=delistedOn))throw Error('Bars must be ordered listed exchange sessions');
   prior=b.date;
  }
  const symbols=periods(security.symbols,{symbols:true});
  const membership=periods(security.membership);
  for(const b of bars){
   const symbol=symbols.find(p=>p.from<=b.date&&(!p.until||b.date<p.until))?.symbol;
   if(!symbol)throw Error('Missing symbol history');
   const key=b.date+':'+symbol;
   if(observedSymbols.has(key))throw Error('A ticker cannot represent multiple securities in one session');
   observedSymbols.add(key);
  }
  const observed=new Set(bars.map(bar=>bar.date));
  for(const {date} of sessions){
   if(date<listedOn||delistedOn&&date>=delistedOn||observed.has(date))continue;
   if(membership.some(period=>within(period,date,date))&&symbols.some(period=>within(period,date,date))){
    throw Error('Missing bar for an eligible security');
   }
  }
  return {id,listedOn,delistedOn,symbols,membership,bars,actions:actions(security.actions,dates),...normalizePointInTimeInputs(security,asOf)};
 });
 return {version:1,adjustment:'raw',benchmarkAdjustment:input.benchmarkAdjustment,benchmarkSymbol:input.benchmarkSymbol,
  provenance:{source,calendar,asOf,...(input.benchmarkAdjustment==='total-return'?{benchmarkSource}:{})},sessions,benchmark,securities};
}

export function researchUniverse(dataset){
 const assets=Object.create(null),entries=new Map();
 for(const security of dataset.securities){
  const byDate=new Map(security.bars.map(bar=>[bar.date,bar]));
  const actionsByDate=new Map();
  for(const action of security.actions){
   if(!actionsByDate.has(action.date))actionsByDate.set(action.date,[]);
   actionsByDate.get(action.date).push(action);
  }
  let scale=1;
  const factors=[];
  assets[security.id]=dataset.sessions.map(({date})=>{
   for(const action of actionsByDate.get(date)??[])if(action.type==='split')scale*=action.numerator/action.denominator;
   if(!Number.isFinite(scale)||scale<1e-12||scale>1e12)throw Error('Unsupported split chain');
   factors.push(scale);
   return byDate.get(date)??null;
  });
  entries.set(security.id,{security,factors,actionsByDate});
 }
 const symbol=(id,date,known=date)=>entries.get(id).security.symbols.findLast(p=>within(p,date,known))?.symbol??null;
 return {
  assets,
  eligible(id,date,known=date){
   const {security}=entries.get(id);
   return date>=security.listedOn&&(!security.delistedOn||date<security.delistedOn)&&
    !!symbol(id,date,known)&&security.membership.some(p=>within(p,date,known));
  },
  symbol,
  actions(id,date){return entries.get(id).actionsByDate.get(date)??[]},
  history(id,index){
   const {factors}=entries.get(id);
   const bars=assets[id];
   let first=index;
   while(first>=0&&bars[first])first--;
   return bars.slice(first+1,index+1).map((bar,i)=>{
    const factor=factors[first+1+i]/factors[index];
    const range=bar.high===undefined?{}:{high:bar.high*factor,low:bar.low*factor};
    return {...bar,...range,open:bar.open*factor,close:bar.close*factor};
   });
  }
 };
}
