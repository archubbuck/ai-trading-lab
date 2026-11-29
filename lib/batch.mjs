import {pinStrategies,assertStrategyPins,strategySpecs} from './strategy-specs.mjs';
import {runBacktest,strategies} from './engine.mjs';
import {analytics} from './analytics.mjs';
import {normalizeQuery} from './market-data.mjs';
import {digest} from './datasets.mjs';
export function batchConfig(input,now=new Date(),{portfolio=false}={}){
 const available=portfolio?strategySpecs:strategies;
 if(!Array.isArray(input.symbols)||input.symbols.length<1||input.symbols.length>8)throw Error('Select 1–8 symbols per batch.');
 if(!Array.isArray(input.strategies)||!input.strategies.length||input.strategies.length>3||input.strategies.some(id=>!available.some(s=>s.id===id&&id!=='benchmark')))throw Error('Select valid experimental strategies.');
 const queries=input.symbols.map(symbol=>normalizeQuery({...input,symbol},now));
 if(new Set(queries.map(q=>q.symbol)).size!==queries.length||new Set(input.strategies).size!==input.strategies.length)throw Error('Duplicate symbols or strategies.');
 if(!Number.isFinite(input.capital)||input.capital<100||input.capital>1e8||!Number.isFinite(input.costBps)||input.costBps<0||input.costBps>100)throw Error('Invalid capital or transaction cost.');
 return {queries,strategies:input.strategies,strategyVersions:pinStrategies(input.strategies),capital:input.capital,costBps:input.costBps};
}
export async function runBatch(config,{load,money,signal}){
 if(config.strategyVersions)assertStrategyPins(config.strategyVersions,config.strategies);
 const results=[],failures=[];
 // Serial provider access bounds concurrent upstream requests. Independent portfolios, not pooled allocation.
 for(const query of config.queries){
  signal?.throwIfAborted();
  try{
   const data=await load({...query,benchmarkSymbol:query.benchmark},signal);
   const base={benchmark:data.benchmark,capital:config.capital,costBps:config.costBps};
   const control=runBacktest({...base,bars:data.benchmark,strategy:'benchmark'},money);
   const sessionHash=await digest(control.equity.map(point=>point.date));
   const rows=config.strategies.map(strategy=>{
    const run=runBacktest({...base,bars:data.bars,strategy},money);
    return {symbol:query.symbol,strategy,datasetId:data.datasetId??null,source:data.source,feed:data.feed??null,adjustment:data.adjustment??null,periodStart:run.equity[0].date,periodEnd:run.equity.at(-1).date,sessions:run.equity.length,sessionHash,metrics:analytics(run,control),run,control};
   });
   results.push(...rows);
  }catch(e){if(signal?.aborted)throw e;failures.push({symbol:query.symbol,error:'Historical data or simulation failed; inspect the single-symbol backtest.'})}
 }
 // Never rank results with different effective trading periods together.
 const groups=new Map();
 for(const row of results){const key=JSON.stringify([row.sessionHash,row.source,row.feed,row.adjustment]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row)}
 const cohorts=[...groups.values()].map(rows=>rows.sort((a,b)=>(b.metrics.sharpe??-Infinity)-(a.metrics.sharpe??-Infinity)||b.metrics.returnPct-a.metrics.returnPct||a.symbol.localeCompare(b.symbol)||a.strategy.localeCompare(b.strategy)));
 return {cohorts,failures,configuration:config,engineVersion:'0.4.0',mode:'independent portfolios',benchmarkPolicy:'matched allocation, price return only',status:failures.length?'partial':'complete'};
}
