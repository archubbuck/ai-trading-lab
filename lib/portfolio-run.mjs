import {seededRandom} from '@accelerate/testing/fixtures';
import {batchConfig} from './batch.mjs';
import {portfolioComparison} from './benchmark-controls.mjs';
import {digest} from './datasets.mjs';
import {definePortfolioExperiment,evaluatePortfolioExperiment} from './portfolio-experiment.mjs';
import {executionPolicy,simulatePortfolio} from './portfolio-engine.mjs';
import {normalizeResearchDataset} from './research-universe.mjs';
import {money} from './sdk.mjs';
import {assertStrategyPins,pinStrategies,strategySpecs} from './strategy-specs.mjs';

export const portfolioEngineVersion='0.11.0';

export async function portfolioRequest(input,now=new Date()){
 const dataset=input.dataset?normalizeResearchDataset(input.dataset,now.toISOString().slice(0,10)):null;
 let config;
 if(dataset){
  if(!Array.isArray(input.strategies)||!input.strategies.length||input.strategies.length>3||
     input.strategies.includes('benchmark')||new Set(input.strategies).size!==input.strategies.length)throw Error('Select 1–3 distinct strategies');
  config={strategies:input.strategies,strategyVersions:pinStrategies(input.strategies),universeHash:await digest(dataset)};
 }else config=batchConfig(input,now,{portfolio:true});
 for(const id of config.strategies){
  const required=strategySpecs.find(spec=>spec.id===id)?.requiredEvidence;
  if(required&&!dataset?.securities.some(security=>security[required]?.length))throw Error('Strategy requires imported point-in-time evidence');
 }
 const {capital=100000,costBps=10,maxPositions=5,seed=42,allocation=.1,cashReserve=.2}=input;
 if(!Number.isFinite(capital)||capital<100||capital>1e8||!Number.isFinite(costBps)||costBps<0||costBps>100||
    !Number.isInteger(maxPositions)||maxPositions<1||maxPositions>8||
    !Number.isFinite(allocation)||allocation<=0||allocation>1||!Number.isFinite(cashReserve)||cashReserve<0||cashReserve>=1)throw Error('Invalid portfolio configuration');
 if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295)throw Error('Choose a seed between 1 and 4294967295.');
 const configuration={...config,capital,costBps,maxPositions,...(input.allocation===undefined?{}:{allocation}),...(input.cashReserve===undefined?{}:{cashReserve}),execution:executionPolicy(input.execution),seed,
  benchmarkLabel:dataset?.benchmarkSymbol??config.queries[0].benchmark,
  benchmarkBasis:dataset?.benchmarkAdjustment==='total-return'?'sourced total return':'split-adjusted price only',validate:input.validate===true};
 return {configuration,dataset};
}

export function freezePortfolio(request,snapshots=[]){
 const {configuration,dataset}=request;
 const assets={},datasetIds={};
 let benchmark=dataset?.benchmark;
 if(!dataset){
  if(snapshots.length!==configuration.queries.length)throw Error('Missing provider snapshots');
  for(const [index,query] of configuration.queries.entries()){
   const data=snapshots[index];
   if(data.symbol!==query.symbol||data.benchmarkSymbol!==query.benchmark||!data.datasetId)throw Error('Persisted dataset required');
   if(benchmark&&JSON.stringify(benchmark)!==JSON.stringify(data.benchmark))throw Error('Benchmark snapshots differ');
   benchmark=data.benchmark;
   assets[query.symbol]=data.bars;
   datasetIds[query.symbol]=data.datasetId;
  }
 }
 return {configuration,dataset,datasetIds,assets,benchmark,engineVersion:portfolioEngineVersion};
}

export async function loadPortfolio(request,load,signal){
 const snapshots=[];
 for(const q of request.configuration.queries??[]){
  signal?.throwIfAborted();
  snapshots.push(await load({...q,benchmarkSymbol:q.benchmark},signal));
 }
 return freezePortfolio(request,snapshots);
}

function executionContext(prepared,accounting){
 const {configuration:c,assets,benchmark,dataset,engineVersion}=prepared;
 if(engineVersion!==portfolioEngineVersion)throw Error('Saved portfolio engine version is unavailable');
 assertStrategyPins(c.strategyVersions,c.strategies);
 return {
  settings:{assets,benchmark,dataset,capital:c.capital,costBps:c.costBps,maxPositions:c.maxPositions,allocation:c.allocation,cashReserve:c.cashReserve,execution:c.execution},
  comparison:{money:accounting,random:seededRandom,seed:c.seed,benchmarkLabel:c.benchmarkLabel,benchmarkBasis:c.benchmarkBasis}
 };
}

export function runPortfolioStrategy(prepared,strategy,signal,accounting=money){
 const {settings,comparison}=executionContext(prepared,accounting);
 if(!prepared.configuration.strategies.includes(strategy))throw Error('Strategy is not in the saved configuration');
 const config={...settings,strategy};
 const run=simulatePortfolio(config,accounting,signal);
 return {strategy,run,...portfolioComparison(run,config,comparison,signal)};
}

export async function evaluatePreparedPortfolio(prepared,signal,codeVersion){
 const {configuration,dataset,datasetIds,assets,benchmark,engineVersion}=prepared;
 let experiment=null,results;
 if(configuration.validate){
  const {settings,comparison}=executionContext(prepared,money);
  const spec=await definePortfolioExperiment(configuration,dataset??{assets,benchmark,datasetIds},{seed:configuration.seed,codeVersion});
  ({results,...experiment}=evaluatePortfolioExperiment(configuration.strategies.map(strategy=>({...settings,strategy})),spec,comparison,signal));
 }else results=configuration.strategies.map(strategy=>runPortfolioStrategy(prepared,strategy,signal));
 return {
  status:experiment?.status??'complete',mode:'shared capital',engineVersion,configuration,datasetIds,
  ...(dataset?{dataset}:{marketInput:{assets,benchmark,datasetIds}}),results,...(experiment?{experiment}:{})
 };
}

export function replayPortfolio(artifact){
 const {mode,engineVersion,configuration,dataset,marketInput,datasetIds}=artifact;
 if(!['shared capital','durable shared capital'].includes(mode)||engineVersion!==portfolioEngineVersion||
    configuration?.validate||!dataset&&!marketInput)throw Error('This saved run has no compatible replay input');
 assertStrategyPins(configuration.strategyVersions,configuration.strategies);
 return {configuration,dataset:dataset??null,engineVersion,datasetIds,
  assets:marketInput?.assets??{},benchmark:dataset?.benchmark??marketInput.benchmark};
}
