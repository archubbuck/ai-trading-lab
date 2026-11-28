import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {batchConfig} from '../../../lib/batch.mjs';
import {simulatePortfolio} from '../../../lib/portfolio-engine.mjs';
import {fixedRuleValidation} from '../../../lib/walk-forward.mjs';
import {analytics} from '../../../lib/analytics.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {saveBatch} from '../../../lib/batch-store.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {money} from '../../../lib/sdk.mjs';
export const runtime='nodejs';
export const maxDuration=60;
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(req){
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 return audited('portfolio.run',subject,async()=>{
 try{
 const raw=await req.text();if(raw.length>16000)return respond({error:'Payload too large'},413);
 const input=JSON.parse(raw),config=batchConfig(input);
 const abort=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
 const assets={},datasetIds={};let benchmark;
 for(const q of config.queries){abort.throwIfAborted();const data=await alpacaHistory({...q,benchmarkSymbol:q.benchmark},abort);if(benchmark&&JSON.stringify(benchmark)!==JSON.stringify(data.benchmark))throw Error('Benchmark snapshots differ; refresh datasets');benchmark=data.benchmark;assets[q.symbol]=data.bars;datasetIds[q.symbol]=data.datasetId??null;}
 const results=config.strategies.map(strategy=>{
 const settings={assets,benchmark,strategy,capital:config.capital,costBps:config.costBps,maxPositions:input.maxPositions??5};
 const run=simulatePortfolio(settings,money,abort);
 const validation=input.validate===true?fixedRuleValidation(settings,money,{},abort):null;
 return {strategy,metrics:analytics(run),run,validation};
 });
 const result={status:'complete',mode:'shared capital',engineVersion:'0.5.0',configuration:config,datasetIds,results};
 const id=await saveBatch(runtimeDb(),result,subject.tenantId);
 return respond({...result,id,results:results.map(({strategy,metrics,run,validation})=>({strategy,metrics,run,validation:validation&&{windows:validation.windows,policy:validation.policy,validation:validation.validation.map(({window,metrics})=>({window,metrics})),holdout:{window:validation.holdout.window,metrics:validation.holdout.metrics}}}))});
 }catch{return respond({error:'Portfolio run failed: verify matching sessions, history length, credentials and database connectivity.'},400)}
});
}
