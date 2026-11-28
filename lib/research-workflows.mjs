import {assertStrategyPins} from './strategy-specs.mjs';
import {DurableWorkflowRunner} from '@accelerate/messaging/workflows';
import {createPostgresWorkflowStore} from '@accelerate/messaging/workflows/postgres';
import {runBacktest} from './engine.mjs';
import {analytics} from './analytics.mjs';
import {digest} from './datasets.mjs';
import {saveBatch} from './batch-store.mjs';
import {alpacaHistory} from './alpaca.mjs';
import {money} from './sdk.mjs';
// One symbol per activity. Each checkpoint contains only dataset references and compact results.
const definition={name:'research-batch',version:1,concurrency:2,stages:[
 Array.from({length:8},(_,i)=>({id:'asset-'+i,kind:'task',handler:'asset-v1-'+i,attempts:3,timeoutMs:40000,retryMs:60000})),
 {id:'assemble',kind:'task',handler:'assemble-v1',attempts:3,timeoutMs:10000,retryMs:60000}
]};
export function researchRunner(db,{load=alpacaHistory,accounting=money}={}){
 if(!db)throw Error('Persistent database required');
 const owner=async id=>{const row=(await db.query('SELECT tenant_id FROM lab_workflow_access WHERE workflow_id=$1',[id])).rows[0];if(!row)throw Error('Unowned workflow');return row.tenant_id};
 const handlers={};
 for(let i=0;i<8;i++)handlers['asset-v1-'+i]=async(config,ctx)=>{
  const tenantId=await owner(ctx.instanceId);
  if(config.strategyVersions)assertStrategyPins(config.strategyVersions,config.strategies);
  const q=config.queries[i];if(!q)return null;
  ctx.signal.throwIfAborted();
  const data=await load({...q,benchmarkSymbol:q.benchmark},ctx.signal);
  if(!data.datasetId)throw Error('Persisted dataset required');
  const base={benchmark:data.benchmark,capital:config.capital,costBps:config.costBps};
  const control=runBacktest({...base,bars:data.benchmark,strategy:'benchmark'},accounting);
  const rows=config.strategies.map(strategy=>{
   ctx.signal.throwIfAborted();
   const run=runBacktest({...base,bars:data.bars,strategy},accounting);
   return {symbol:q.symbol,strategy,datasetId:data.datasetId,source:data.source,feed:data.feed??null,adjustment:data.adjustment??null,periodStart:run.equity[0].date,periodEnd:run.equity.at(-1).date,sessions:run.equity.length,sessionHash:null,metrics:analytics(run,control),run,control};
  });
  const sessionHash=await digest(control.equity.map(x=>x.date));
  rows.forEach(row=>row.sessionHash=sessionHash);
  const id=await saveBatch(db,{status:'complete',mode:'workflow-asset',engineVersion:'0.6.0',configuration:config,rows},tenantId);
  ctx.signal.throwIfAborted();
  return {id,symbol:q.symbol};
 };
 handlers['assemble-v1']=async(input,ctx)=>{
  const tenantId=await owner(ctx.instanceId);
  const entries=Object.values(input).filter(Boolean);
  const rows=[];let configuration;
  for(const entry of entries){
   ctx.signal.throwIfAborted();
   const record=(await db.query('SELECT b.payload FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id WHERE b.id=$1 AND a.tenant_id=$2',[entry.id,tenantId])).rows[0]?.payload;
   if(!record||await digest(record)!==entry.id||record.mode!=='workflow-asset')throw Error('Missing or invalid persisted asset result');
   configuration=record.configuration;rows.push(...record.rows);
  }
  const groups=new Map();
  for(const row of rows){const key=JSON.stringify([row.sessionHash,row.source,row.feed,row.adjustment]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row)}
  const cohorts=[...groups.values()].map(group=>group.sort((a,b)=>(b.metrics.sharpe??-Infinity)-(a.metrics.sharpe??-Infinity)||b.metrics.returnPct-a.metrics.returnPct||a.symbol.localeCompare(b.symbol)||a.strategy.localeCompare(b.strategy)));
  const id=await saveBatch(db,{status:'complete',mode:'durable independent portfolios',engineVersion:'0.6.0',configuration,cohorts,failures:[],benchmarkPolicy:'matched allocation; price return only'},tenantId);
  return {id,comparisons:rows.length};
 };
 return new DurableWorkflowRunner(createPostgresWorkflowStore(db),[definition],handlers);
}
export const terminal=status=>['completed','failed','cancelled','compensation-failed'].includes(status);
export function publicStatus(state){return {id:state.id,status:state.status,completed:state.completed.length,total:state.plan.nodes.length,steps:Object.entries(state.steps).map(([path,p])=>({path,phase:p.phase,attempt:p.attempt})),result:state.status==='completed'?state.output:null}}
