import {getWorkflowArtifact,saveBatch} from './batch-store.mjs';
import {freezePortfolio,portfolioEngineVersion,runPortfolioStrategy} from './portfolio-run.mjs';

export const portfolioWorkflowNames={
 imported:'shared-portfolio-import',
 provider:'shared-portfolio-provider'
};
function task(id,handler,timeoutMs=40000){
 return {id,kind:'task',handler,attempts:3,timeoutMs,retryMs:60000};
}

const strategyStage=Array.from({length:3},(_,index)=>task('strategy-'+index,'portfolio-strategy-v1-'+index));
const assemble=task('assemble','portfolio-assemble-v1',25000);

export const portfolioDefinitions=[
 {name:portfolioWorkflowNames.imported,version:1,concurrency:2,stages:[
  task('prepare','portfolio-prepare-import-v1',25000),strategyStage,assemble
 ]},
 {name:portfolioWorkflowNames.provider,version:1,concurrency:2,stages:[
  Array.from({length:8},(_,index)=>task('snapshot-'+index,'portfolio-snapshot-v1-'+index)),
  task('prepare','portfolio-prepare-provider-v1',25000),strategyStage,assemble
 ]}
];

export function portfolioHandlers(db,{load,accounting,owner}){
 const handlers={};
 const read=(tenant,ctx,id,mode)=>getWorkflowArtifact(db,tenant,ctx.instanceId,id,mode);
 const save=async(tenant,ctx,mode,content)=>{
  ctx.signal.throwIfAborted();
  return saveBatch(db,{mode,workflowId:ctx.instanceId,...content},tenant);
 };
 const prepare=async(tenant,ctx,source,snapshots)=>{
  const prepared=source.prepared??freezePortfolio(source.request,snapshots);
  if(prepared.engineVersion!==portfolioEngineVersion||prepared.configuration.validate)throw Error('Unsupported durable portfolio configuration');
  const id=await save(tenant,ctx,'workflow-portfolio-prepared',{prepared,replayOf:source.replayOf??null});
  return {preparedId:id};
 };

 handlers['portfolio-prepare-import-v1']=async({inputId},ctx)=>{
  const tenant=await owner(ctx.instanceId);
  const source=await read(tenant,ctx,inputId,'workflow-portfolio-request');
  return prepare(tenant,ctx,source,[]);
 };
 for(let index=0;index<8;index++)handlers['portfolio-snapshot-v1-'+index]=async({inputId},ctx)=>{
  const tenant=await owner(ctx.instanceId);
  const source=await read(tenant,ctx,inputId,'workflow-portfolio-request');
  const query=source.request.configuration.queries[index];
  if(!query)return null;
  ctx.signal.throwIfAborted();
  const data=await load({...query,benchmarkSymbol:query.benchmark},ctx.signal);
  const {symbol,benchmarkSymbol,datasetId,bars,benchmark}=data;
  if(!datasetId)throw Error('Persisted dataset required');
  const snapshotId=await save(tenant,ctx,'workflow-portfolio-snapshot',{inputId,index,data:{symbol,benchmarkSymbol,datasetId,bars,benchmark}});
  return {snapshotId,index,inputId};
 };
 handlers['portfolio-prepare-provider-v1']=async(input,ctx)=>{
  const tenant=await owner(ctx.instanceId);
  const references=Object.values(input).filter(Boolean).sort((a,b)=>a.index-b.index);
  if(!references.length)throw Error('Missing portfolio snapshots');
  const {inputId}=references[0];
  const source=await read(tenant,ctx,inputId,'workflow-portfolio-request');
  const snapshots=await Promise.all(references.map(async ref=>{
   const snapshot=await read(tenant,ctx,ref.snapshotId,'workflow-portfolio-snapshot');
   if(snapshot.inputId!==inputId||snapshot.index!==ref.index)throw Error('Unexpected portfolio snapshot');
   return snapshot.data;
  }));
  return prepare(tenant,ctx,source,snapshots);
 };

 for(let index=0;index<3;index++)handlers['portfolio-strategy-v1-'+index]=async({preparedId},ctx)=>{
  const tenant=await owner(ctx.instanceId);
  const {prepared}=await read(tenant,ctx,preparedId,'workflow-portfolio-prepared');
  const strategy=prepared.configuration.strategies[index];
  if(!strategy)return null;
  const result=runPortfolioStrategy(prepared,strategy,ctx.signal,accounting);
  const resultId=await save(tenant,ctx,'workflow-portfolio-strategy',{preparedId,index,result});
  return {preparedId,resultId,index};
 };
 handlers['portfolio-assemble-v1']=async(input,ctx)=>{
  const tenant=await owner(ctx.instanceId);
  const references=Object.values(input).filter(Boolean).sort((a,b)=>a.index-b.index);
  if(!references.length)throw Error('No portfolio strategy results');
  const {preparedId}=references[0];
  const {prepared,replayOf}=await read(tenant,ctx,preparedId,'workflow-portfolio-prepared');
  const {configuration,dataset,datasetIds,assets,benchmark,engineVersion}=prepared;
  if(references.length!==configuration.strategies.length)throw Error('Missing portfolio strategy results');
  const results=await Promise.all(references.map(async (ref,index)=>{
   const entry=await read(tenant,ctx,ref.resultId,'workflow-portfolio-strategy');
   if(entry.preparedId!==preparedId||entry.index!==index||entry.result.strategy!==configuration.strategies[index])throw Error('Unexpected strategy result');
   return entry.result;
  }));
  const id=await save(tenant,ctx,'durable shared capital',{
   status:'complete',engineVersion,configuration,datasetIds,replayOf,results,
   ...(dataset?{dataset}:{marketInput:{assets,benchmark,datasetIds}})
  });
  return {id,comparisons:results.length};
 };
 return handlers;
}
