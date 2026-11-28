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

export async function syncMarket(db,{now=new Date(),loadCalendar=alpacaCalendar,loadBars=alpacaIncremental,signal=AbortSignal.timeout(40000)}={}){
 if(!db)throw Error('Database required');
 return withMarketLease(db,'market-sync',async()=>{
  const watch=(await db.query("SELECT symbol,last_session::text AS last_session FROM lab_market_watch WHERE enabled ORDER BY last_attempt NULLS FIRST,symbol LIMIT 2")).rows;
  const result={inspected:0,advanced:0,errors:0,failures:[]};
  for(const entry of watch){
   if(signal.aborted)break;
   result.inspected++;
   const outcome=await syncSymbol(db,entry,{now,loadCalendar,loadBars,signal});
   if(outcome?.reason)result.failures.push(outcome);
   else if(outcome?.advanced)result.advanced++;
  }
  result.errors=result.failures.length;
  if(signal.aborted&&result.inspected<watch.length)result.deferred=watch.length-result.inspected;
  return result;
 },{signal,waitMs:1000,leaseMs:120000});
}

async function syncSymbol(db,{symbol,last_session},{now,loadCalendar,loadBars,signal}){
 const window=ingestionWindow(last_session,now);
 await db.query('UPDATE lab_market_watch SET last_attempt=clock_timestamp() WHERE symbol=$1',[symbol]);
 if(!window)return;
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
