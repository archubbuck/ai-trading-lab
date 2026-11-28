import {strategySpecs,pinStrategies} from './strategy-specs.mjs';
import {fixedRuleValidation} from './walk-forward.mjs';
import {validateBars} from './engine.mjs';
export function evaluateCatalog({symbol,bars,benchmark,capital=100000,costBps=10},money,signal){
 validateBars(bars);validateBars(benchmark);
 if(bars.length!==benchmark.length||bars.some((b,i)=>b.date!==benchmark[i].date))throw Error('Unmatched sessions');
 const ids=strategySpecs.filter(s=>s.id!=='benchmark').map(s=>s.id);
 const configuration={queries:[{symbol,start:bars[0].date,end:bars.at(-1).date}],strategies:ids,strategyVersions:pinStrategies(ids),capital,costBps};
 const rows=ids.map(strategy=>{
 signal?.throwIfAborted();
 const result=fixedRuleValidation({assets:{[symbol]:bars},benchmark,strategy,capital,costBps},money,{},signal);
 const validation=result.validation.map(({window,metrics})=>({window,metrics}));
 const score=validation.reduce((sum,x)=>sum+x.metrics.returnPct,0)/validation.length;
 return {strategy,strategyVersion:configuration.strategyVersions[strategy],score,validation,holdout:{window:result.holdout.window,metrics:result.holdout.metrics},windows:result.windows};
 });
 rows.sort((a,b)=>b.score-a.score||a.strategy.localeCompare(b.strategy));
 return {status:'complete',mode:'catalog evaluation',engineVersion:'0.9.0',configuration,rankingPolicy:'Mean validation-window net return; holdout excluded from ranking; fixed rules; split-adjusted price returns only',rows};
}
