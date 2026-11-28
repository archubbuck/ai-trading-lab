import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {batchConfig} from '../../../lib/batch.mjs';
import {simulatePortfolio} from '../../../lib/portfolio-engine.mjs';
import {fixedRuleValidation} from '../../../lib/walk-forward.mjs';
import {analytics} from '../../../lib/analytics.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {saveBatch} from '../../../lib/batch-store.mjs';
import {normalizeResearchDataset} from '../../../lib/research-universe.mjs';
import {pinStrategies} from '../../../lib/strategy-specs.mjs';
import {digest} from '../../../lib/datasets.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {money} from '../../../lib/sdk.mjs';

export const runtime='nodejs';
export const maxDuration=60;
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

export async function POST(req){
 const subject=await access(req,'backtests.run');
 if(!subject)return forbidden();
 return audited('portfolio.run',subject,async()=>{
  let input;
  const raw=await req.text();
  if(raw.length>1800000)return respond({error:'Portfolio input exceeds the upload limit'},413);
  try{input=JSON.parse(raw)}catch{return respond({error:'Invalid portfolio JSON'},400)}
  if(!input||typeof input!=='object'||Array.isArray(input))return respond({error:'Invalid portfolio request'},400);
  if(subject.local&&!input.dataset)return forbidden();
  if(!input.dataset&&raw.length>16000)return respond({error:'Provider request is too large'},413);
  try{
   const abort=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
   const dataset=input.dataset?normalizeResearchDataset(input.dataset):null;
   const datasetIds={},assets={};
   let benchmark=dataset?.benchmark,config;
   if(dataset){
    if(!Array.isArray(input.strategies)||!input.strategies.length||input.strategies.length>3||new Set(input.strategies).size!==input.strategies.length)throw Error('Select 1–3 distinct strategies');
    config={strategies:input.strategies,strategyVersions:pinStrategies(input.strategies),capital:input.capital,costBps:input.costBps,universeHash:await digest(dataset)};
   }else{
    config=batchConfig(input);
    for(const q of config.queries){
     abort.throwIfAborted();
     const data=await alpacaHistory({...q,benchmarkSymbol:q.benchmark},abort);
     if(benchmark&&JSON.stringify(benchmark)!==JSON.stringify(data.benchmark))throw Error('Benchmark snapshots differ');
     benchmark=data.benchmark;
     assets[q.symbol]=data.bars;
     datasetIds[q.symbol]=data.datasetId??null;
    }
   }
   const maxPositions=input.maxPositions??5;
   const execution=input.execution;
   const results=config.strategies.map(strategy=>{
    const settings={assets,benchmark,dataset,strategy,capital:config.capital,costBps:config.costBps,maxPositions,execution};
    const run=simulatePortfolio(settings,money,abort);
    const validation=input.validate===true?fixedRuleValidation(settings,money,{},abort):null;
    return {strategy,metrics:analytics(run),run,validation};
   });
   const result={
    status:'complete',mode:'shared capital',engineVersion:'0.10.0',
    configuration:{...config,maxPositions,execution:results[0].run.execution,validate:input.validate===true},
    datasetIds,...(dataset?{dataset}:{}),results
   };
   const id=await saveBatch(subject.local?null:runtimeDb(),result,subject.tenantId);
   return respond({...result,dataset:undefined,source:dataset?dataset.provenance:{source:'Alpaca IEX, split adjusted'},id,
    results:results.map(({strategy,metrics,run:{orders,...run},validation})=>({
     strategy,metrics,run,orderCount:orders.length,
     validation:validation&&{windows:validation.windows,policy:validation.policy,
      validation:validation.validation.map(({window,metrics})=>({window,metrics})),
      holdout:{window:validation.holdout.window,metrics:validation.holdout.metrics}}
    }))
   });
  }catch(error){
   const original=error?.message;
   const explain=['Held security has no executable or valuation bar','Fractional split entitlement requires sourced cash-in-lieu',
    'Simultaneous split and dividend require sourced entitlement units','Invalid or incomplete exchange session',
    'Benchmark must cover the supplied exchange calendar','Version 1 requires raw security bars and a split-adjusted benchmark',
    'Document dataset and calendar provenance','Invalid or overlapping history','Unverifiable corporate action','Missing bar for an eligible security'];
   return respond({error:explain.includes(original)?original:'Portfolio run failed. Check the dataset, execution settings and session coverage.'},400);
  }
 });
}
