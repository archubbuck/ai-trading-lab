import {alpacaCalendar,alpacaIncremental} from './alpaca.mjs';
import {exchangeCalendar,coverage,completedSessions} from './exchange-calendar.mjs';
import {withMarketLease} from './market-coordination.mjs';
const shift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
export function ingestionWindow(lastSession,now=new Date()){
 const end=shift(now.toISOString().slice(0,10),-1);
 const start=lastSession?shift(lastSession,1):shift(end,-30);
 if(start>end)return null;
 return {start,end:shift(start,31)<end?shift(start,31):end};
}
export async function syncMarket(db,{now=new Date(),loadCalendar=alpacaCalendar,loadBars=alpacaIncremental,signal=AbortSignal.timeout(40000)}={}){
 if(!db)throw Error('Database required');
 return withMarketLease(db,'market-sync',async()=>{
 const watch=(await db.query("SELECT symbol,last_session::text AS last_session FROM lab_market_watch WHERE enabled ORDER BY last_attempt NULLS FIRST,symbol LIMIT 1")).rows;
 if(!watch.length)return {inspected:0,advanced:0,errors:0};
 const {symbol,last_session}=watch[0],window=ingestionWindow(last_session,now);
 await db.query('UPDATE lab_market_watch SET last_attempt=now() WHERE symbol=$1',[symbol]);
 if(!window)return {inspected:1,advanced:0,errors:0};
 try{
 const sessions=completedSessions(await exchangeCalendar(db,window.start,window.end,(a,b)=>loadCalendar(a,b,signal,db)),now);
 if(!sessions.length){await db.query("UPDATE lab_market_watch SET status='current' WHERE symbol=$1",[symbol]);return {inspected:1,advanced:0,errors:0}}
 signal.throwIfAborted();
 const data=await loadBars({symbol,benchmark:symbol,start:window.start,end:window.end},signal,db);
 if(data.feed!=='iex'||data.adjustment!=='split'||data.symbol!==symbol)throw Error('Invalid incremental provenance');
 const c=coverage(data.bars,sessions);
 if(c.missing.length||c.unexpected.length||data.bars.length!==sessions.length)throw Error('Incomplete market data coverage');
 signal.throwIfAborted();
 await db.transaction(async tx=>{
 await tx.query("INSERT INTO lab_daily_bars(symbol,feed,adjustment,session_date,payload) SELECT $1,'iex','split',(b->>'date')::date,b FROM jsonb_array_elements($2::jsonb) b ON CONFLICT(symbol,feed,adjustment,session_date) DO UPDATE SET payload=EXCLUDED.payload,retrieved_at=now()",[symbol,JSON.stringify(data.bars)]);
 await tx.query("UPDATE lab_market_watch SET last_session=$2,last_success=now(),status='synced' WHERE symbol=$1",[symbol,sessions.at(-1).date]);
 });
 return {inspected:1,advanced:1,errors:0};
 }catch{await db.query("UPDATE lab_market_watch SET status='error' WHERE symbol=$1",[symbol]);return {inspected:1,advanced:0,errors:1}}
 },{signal,waitMs:1000,leaseMs:120000});
}
