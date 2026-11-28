import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {batchConfig} from '../../../lib/batch.mjs';
import {executionPolicy,simulatePortfolio} from '../../../lib/portfolio-engine.mjs';
import {portfolioComparison} from '../../../lib/benchmark-controls.mjs';
import {definePortfolioExperiment,evaluatePortfolioExperiment} from '../../../lib/portfolio-experiment.mjs';
import {seededRandom} from '@accelerate/testing/fixtures';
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


const engineVersion='0.11.0';
function plotPoints(points,limit=240){
 if(points.length<=limit)return points;
 return Array.from({length:limit},(_,i)=>points[Math.floor(i*(points.length-1)/(limit-1))]);
}
function presentRun({run:{orders,trades,equity,...run},controls,...rest}){
 return {...rest,run:{...run,trades:trades.slice(-200),equity:plotPoints(equity)},tradeCount:trades.length,orderCount:orders.length,
  controls:controls.map(control=>({...control,equity:plotPoints(control.equity)}))};
}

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
   const maxPositions=input.maxPositions??5,seed=input.seed??42;
   if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295)throw Error('Choose a seed between 1 and 4294967295.');
   const execution=executionPolicy(input.execution);
   const settings=config.strategies.map(strategy=>({
    assets,benchmark,dataset,strategy,capital:config.capital??100000,costBps:config.costBps??10,maxPositions,execution
   }));
   const benchmarkLabel=dataset?.benchmarkSymbol??config.queries[0].benchmark;
   const benchmarkBasis=dataset?.benchmarkAdjustment==='total-return'?'sourced total return':'split-adjusted price only';
   const comparison={money,random:seededRandom,seed,benchmarkLabel,benchmarkBasis};
   const configuration={...config,capital:settings[0].capital,costBps:settings[0].costBps,maxPositions,execution,seed,benchmarkLabel,benchmarkBasis,validate:input.validate===true};
   const marketInput=dataset??{assets,benchmark,datasetIds};
   let experiment=null,results;
   if(configuration.validate){
    const gitSha=process.env.VERCEL_GIT_COMMIT_SHA;
    const codeVersion=/^[a-f0-9]{40}$/.test(gitSha??'')?gitSha:'portfolio-engine-'+engineVersion;
    const spec=await definePortfolioExperiment(configuration,marketInput,{seed,codeVersion});
    ({results,...experiment}=evaluatePortfolioExperiment(settings,spec,comparison,abort));
   }else{
    results=settings.map(config=>{
     const run=simulatePortfolio(config,money,abort);
     return {strategy:config.strategy,run,...portfolioComparison(run,config,comparison,abort)};
    });
   }
   const result={
    status:experiment?.status??'complete',mode:'shared capital',engineVersion,configuration,datasetIds,
    ...(dataset?{dataset}:experiment?{marketInput}:{}),results,...(experiment?{experiment}:{})
   };
   const id=await saveBatch(subject.local?null:runtimeDb(),result,subject.tenantId);
   return respond({...result,dataset:undefined,marketInput:undefined,source:dataset?dataset.provenance:{source:'Alpaca IEX, split adjusted'},id,
    results:results.map(presentRun),
    ...(experiment?{experiment:{...experiment,holdout:experiment.holdout?presentRun(experiment.holdout):null}}:{})
   });
  }catch(error){
   const original=error?.message;
   const explain=['Held security has no executable or valuation bar','Fractional split entitlement requires sourced cash-in-lieu',
    'Simultaneous split and dividend require sourced entitlement units','Invalid or incomplete exchange session',
    'Benchmark must cover the supplied exchange calendar','Version 1 requires raw security bars and a declared benchmark series','Total-return benchmarks require a named source','Choose a seed between 1 and 4294967295.',
    'Document dataset and calendar provenance','Invalid or overlapping history','Unverifiable corporate action','Missing bar for an eligible security'];
   return respond({error:explain.includes(original)?original:'Portfolio run failed. Check the dataset, execution settings and session coverage.'},400);
  }
 });
}
