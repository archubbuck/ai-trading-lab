import {DurableWorkflowRunner} from '@accelerate/messaging/workflows';
import {createPostgresWorkflowStore} from '@accelerate/messaging/workflows/postgres';
import {alpacaCalendar,alpacaIncremental} from './alpaca.mjs';
import {exchangeCalendar,coverage,completedSessions} from './exchange-calendar.mjs';
import {withMarketLease} from './market-coordination.mjs';

const shift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const errors=new Map([
 ['Alpaca calendar permission rejected.','PROVIDER_PERMISSION'],
 ['Alpaca credentials unavailable','PROVIDER_CREDENTIALS'],
 ['Alpaca credentials are not configured on the server.','PROVIDER_CREDENTIALS'],
 ['Alpaca credentials or market data permission rejected.','PROVIDER_PERMISSION'],
 ['Alpaca rate limit reached; retry later.','PROVIDER_RATE_LIMIT'],
 ['Market data request limit reached','PROVIDER_RATE_LIMIT'],
 ['Market data request limit reached. Retry later.','PROVIDER_RATE_LIMIT'],
 ['Market provider temporarily unavailable','PROVIDER_COOLDOWN']
]);

export function ingestionWindow(lastSession,now=new Date()){
 const end=shift(now.toISOString().slice(0,10),-1);
 const start=lastSession?shift(lastSession,1):shift(end,-30);
 if(start>end)return null;
 return {start,end:shift(start,31)<end?shift(start,31):end};
}

const definition={
 name:'market-ingestion',version:1,concurrency:1,
 stages:[{id:'batch',kind:'task',handler:'market-batch-v1',attempts:3,timeoutMs:40000,retryMs:60000}]
};

// A daily batch owns the original cutoff and checkpoints. On replay, a committed
// symbol is skipped and only the symbols that still need data call the provider.
export async function syncMarket(db,{now=new Date(),loadCalendar=alpacaCalendar,loadBars=alpacaIncremental,
 signal=AbortSignal.timeout(50000),resumeOnly=false}={}){
 if(!db)throw Error('Database required');
 return withMarketLease(db,'market-sync',async()=>{
  const store=createPostgresWorkflowStore(db);
  const runner=new DurableWorkflowRunner(store,[definition],{
   async 'market-batch-v1'(input,context){
    const signalForBatch=AbortSignal.any([signal,context.signal]);
    let failed=false;
    for(const entry of input.watch){
     signalForBatch.throwIfAborted();
     const outcome=await syncSymbol(db,entry,{now:new Date(input.cutoff),loadCalendar,loadBars,signal:signalForBatch});
     if(outcome?.reason)failed=true;
    }
    if(failed)throw Error('Market ingestion requires retry');
    return {inspected:input.watch.length};
   }
  });
  const cutoff=now.toISOString().slice(0,10);
  const existing=(await db.query(`
   SELECT id FROM accelerate_workflows
   WHERE id LIKE 'market-ingestion-%' AND state->'plan'->>'name'=$1 AND state->>'status'='running'
   ORDER BY id LIMIT 1
  `,[definition.name])).rows[0];
  if(resumeOnly&&!existing)return {workflowId:null,status:'idle',failures:[]};
  const id=existing?.id??'market-ingestion-'+cutoff;
  let state=await runner.inspect(id);
  if(!state){
   const {rows}=await db.query(`
    SELECT symbol,last_session::text AS last_session
    FROM lab_market_watch WHERE enabled ORDER BY last_attempt NULLS FIRST,symbol LIMIT 2
   `);
   if(!rows.length)return {workflowId:null,status:'idle',failures:[]};
   await runner.start(id,definition.name,definition.version,{cutoff:cutoff+'T00:00:00.000Z',watch:rows});
  }
  await runner.tick(id);
  // The SDK finalizes completion on the tick after the last task is persisted.
  state=await runner.inspect(id);
  if(state.status==='running'&&state.completed.length===state.plan.nodes.length){
   await runner.tick(id);
   state=await runner.inspect(id);
  }
  const {rows:failures}=await db.query(`
   SELECT symbol,last_error AS reason FROM lab_market_watch
   WHERE enabled AND symbol=ANY($1::text[]) AND last_error IS NOT NULL ORDER BY symbol
  `,[state.input.watch.map(entry=>entry.symbol)]);
  return {workflowId:id,status:state.status,failures};
 },{signal,waitMs:1000,leaseMs:120000});
}

async function syncSymbol(db,{symbol,last_session},{now,loadCalendar,loadBars,signal}){
 const window=ingestionWindow(last_session,now);
 const eligible=await db.query(`
  UPDATE lab_market_watch SET last_attempt=clock_timestamp()
  WHERE symbol=$1 AND enabled AND last_session IS NOT DISTINCT FROM $2::date
 `,[symbol,last_session]);
 if(!eligible.rowCount)return;
 if(!window){
  await db.query("UPDATE lab_market_watch SET status='current',last_error=NULL WHERE symbol=$1",[symbol]);
  return;
 }
 let stage='CALENDAR_UNAVAILABLE';
 try{
  const sessions=completedSessions(await exchangeCalendar(db,window.start,window.end,(a,b)=>loadCalendar(a,b,signal,db)),now);
  if(!sessions.length){
   await db.query("UPDATE lab_market_watch SET status='current',last_error=NULL WHERE symbol=$1",[symbol]);
   return;
  }
  stage='PROVIDER_UNAVAILABLE';
  signal.throwIfAborted();
  const query={symbol,benchmark:symbol,start:window.start,end:sessions.at(-1).date};
  const data=await loadBars(query,signal,db);
  stage='INVALID_PROVENANCE';
  if(data.feed!=='iex'||data.adjustment!=='split'||data.symbol!==symbol)throw Error(stage);
  stage='INCOMPLETE_COVERAGE';
  const c=coverage(data.bars,sessions);
  if(c.missing.length||c.unexpected.length||data.bars.length!==sessions.length)throw Error(stage);
  stage='STORAGE_UNAVAILABLE';
  signal.throwIfAborted();
  await db.transaction(async tx=>{
   const eligible=await tx.query(`
    SELECT 1 FROM lab_market_watch
    WHERE symbol=$1 AND enabled AND last_session IS NOT DISTINCT FROM $2::date FOR UPDATE
   `,[symbol,last_session]);
   signal.throwIfAborted();
   if(!eligible.rowCount)return;
   await tx.query(`
    INSERT INTO lab_daily_bars(symbol,feed,adjustment,session_date,payload)
    SELECT $1,'iex','split',(b->>'date')::date,b FROM jsonb_array_elements($2::jsonb) b
    ON CONFLICT(symbol,feed,adjustment,session_date) DO UPDATE
    SET payload=EXCLUDED.payload,retrieved_at=now()
    WHERE lab_daily_bars.payload IS DISTINCT FROM EXCLUDED.payload
   `,[symbol,JSON.stringify(data.bars)]);
   await tx.query("UPDATE lab_market_watch SET last_session=$2,last_success=now(),status='synced',last_error=NULL WHERE symbol=$1",[symbol,sessions.at(-1).date]);
  });
  return {advanced:true};
 }catch(error){
  const reason=signal.aborted?'DEADLINE_EXCEEDED':errors.get(error?.message)??stage;
  await db.query("UPDATE lab_market_watch SET status='error',last_error=$2 WHERE symbol=$1",[symbol,reason]);
  return {symbol,reason};
 }
}
