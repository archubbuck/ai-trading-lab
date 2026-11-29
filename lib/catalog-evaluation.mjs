import {singleAssetSpecs,pinStrategies} from './strategy-specs.mjs';
import {fixedRuleValidation} from './walk-forward.mjs';
import {analytics} from './analytics.mjs';
import {hasDailyRanges,validateBars} from './engine.mjs';
export function benchmarkWindow(bars,window,capital,costBps,money){
 const price=money.of(bars[window.start+1].open*(1+costBps/10000));
 const shares=Math.floor(capital*.1/money.number(price));
 const cash=money.sub(money.of(capital),money.times(price,shares));
 const equity=bars.slice(window.start,window.end).map((b,i)=>({date:b.date,value:i===0?capital:money.number(money.add(cash,money.times(money.of(b.close),shares)))}));
 return {capital,equity,returnPct:(equity.at(-1).value/capital-1)*100};
}
export function evaluateCatalog({symbol,bars,benchmark,capital=100000,costBps=10,strategyIds},money,signal){
 validateBars(bars);validateBars(benchmark);
 if(bars.length!==benchmark.length||bars.some((b,i)=>b.date!==benchmark[i].date))throw Error('Unmatched sessions');
 const available=singleAssetSpecs.filter(spec=>spec.id!=='benchmark');
 const skipped=available.filter(spec=>spec.requiredBars==='ohlc'&&!hasDailyRanges(bars)).map(spec=>({strategy:spec.id,reason:'Valid daily OHLC ranges required'}));
 const supported=available.map(spec=>spec.id);
 const ids=strategyIds??supported.filter(id=>!skipped.some(item=>item.strategy===id));
 if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!supported.includes(id)))throw Error('Invalid evaluation strategy selection');
 const configuration={queries:[{symbol,start:bars[0].date,end:bars.at(-1).date}],strategies:ids,strategyVersions:pinStrategies(ids),capital,costBps};
 const rows=ids.map(strategy=>{
 signal?.throwIfAborted();
 const result=fixedRuleValidation({assets:{[symbol]:bars},benchmark,strategy,capital,costBps},money,{},signal);
 const summarize=({window,run})=>({window,metrics:analytics(run,benchmarkWindow(benchmark,window,capital,costBps,money))});
 const validation=result.validation.map(summarize);
 const score=validation.reduce((sum,x)=>sum+x.metrics.returnPct,0)/validation.length;
 return {strategy,strategyVersion:configuration.strategyVersions[strategy],score,validation,holdout:summarize(result.holdout),windows:result.windows};
 });
 rows.sort((a,b)=>b.score-a.score||a.strategy.localeCompare(b.strategy));
 return {status:'complete',mode:'catalog evaluation',engineVersion:'0.9.0',benchmarkPolicy:'10% initial allocation at second window open, remaining cash uninvested; same entry cost; mark-to-market price returns, no dividends',configuration,...(!strategyIds&&skipped.length?{skipped}:{}),rankingPolicy:'Mean validation-window net return; holdout excluded from ranking; fixed rules; split-adjusted price returns only',rows};
}
