import {createPostgresLedger} from '@accelerate/data/ledger/postgres';
import {alpacaCalendar,alpacaClosingBars} from './alpaca.mjs';
import {exchangeCalendar} from './exchange-calendar.mjs';
import {withMarketLease} from './market-coordination.mjs';
import {lockBook,reconcileInTransaction} from './paper-store.mjs';
import {cents} from './paper-accounting.mjs';
import {sessionDate} from './paper-valuation.mjs';

const priceSource='alpaca:iex:raw:1min';
const minuteMs=60_000;
const finalWindowMs=30*minuteMs;
const dataDelayMs=15*minuteMs;
const maxHoldings=8;
const maxBooksPerTick=4;
const retryDelayMs=15*minuteMs;

export const closeValuationCronEnabled=(env=process.env)=>
 env.VERCEL_ENV==='production'&&env.LAB_PAPER_CLOSE_VALUATIONS_ENABLED==='1';

export async function setCloseValuationSchedule(db,{tenantId,bookId},enabled){
 if(typeof enabled!=='boolean')throw Error('Invalid schedule choice');
 return db.transaction(async tx=>{
  await lockBook(tx,tenantId,bookId);
  if(enabled&&await isBrokerMapped(tx,tenantId,bookId))throw Error('Broker-mapped portfolio');
  await tx.query(`
   UPDATE lab_paper_books
   SET close_valuation_since=CASE WHEN $3 THEN clock_timestamp() ELSE NULL END,
       close_valuation_attempted_at=NULL,close_valuation_status=NULL
   WHERE tenant_id=$1 AND id=$2 AND (close_valuation_since IS NOT NULL)<>$3
  `,[tenantId,bookId,enabled]);
  return {enabled};
 });
}

async function isBrokerMapped(db,tenantId,bookId){
 return (await db.query('SELECT 1 FROM lab_paper_broker_accounts WHERE tenant_id=$1 AND book_id=$2',[tenantId,bookId])).rowCount>0;
}

function closingMarks(response,symbols,start,close){
 if(!response?.bars||typeof response.bars!=='object'||Array.isArray(response.bars)||response.next_page_token)throw Error('Incomplete closing data response');
 const marks=new Map();
 for(const symbol of symbols){
  const bars=Object.hasOwn(response.bars,symbol)?response.bars[symbol]:[];
  if(!Array.isArray(bars)||bars.length>30)throw Error('Invalid closing bars');
  const seen=new Set();
  for(const bar of bars){
   const at=Date.parse(bar?.t);
   if(!Number.isFinite(at)||at%minuteMs!==0||at<start||at>=close||seen.has(at)||
      !Number.isFinite(bar.c)||bar.c<=0||bar.c>1_000_000||cents(bar.c.toFixed(2))<=0n){
    throw Error('Invalid closing bar');
   }
   seen.add(at);
   if(at>(marks.get(symbol)?.at??0))marks.set(symbol,{at,priceMinor:cents(bar.c.toFixed(2))});
  }
 }
 return marks;
}

async function readClosingLedger(tx,scope,session){
 const {tenantId,bookId}=scope;
 const book=await lockBook(tx,tenantId,bookId);
 if(!book.close_valuation_since||Date.parse(book.close_valuation_since)>Date.parse(session.close)||
    Date.parse(book.created_at)>Date.parse(session.close)||await isBrokerMapped(tx,tenantId,bookId))return {status:'ineligible'};
 if((await tx.query('SELECT 1 FROM lab_paper_valuations WHERE book_id=$1 AND observed_at=$2',[bookId,session.close])).rowCount){
  return {status:'already-recorded'};
 }
 if(!(await reconcileInTransaction(tx,scope)).matched)return {status:'reconciliation-required'};
 const ledger=createPostgresLedger(tx,bookId);
 const opening=await ledger.get('opening');
 if(!opening||Date.parse(opening.effectiveAt)>Date.parse(session.close)){
  return {status:'no-opening-capital'};
 }
 const cashMinor=cents(await ledger.balance('cash',session.close));
 const {rows}=await tx.query(`
  SELECT f.payload->>'symbol' AS symbol,
   sum((f.payload->>'shares')::bigint * CASE WHEN f.payload->>'side'='buy' THEN 1 ELSE -1 END)::text AS shares
  FROM lab_paper_fills f JOIN accelerate_ledger_journals j ON j.book=f.book_id AND j.id='fill:'||f.id
  WHERE f.book_id=$1 AND j.effective_at<=$2 AND NOT EXISTS (
   SELECT 1 FROM accelerate_ledger_journals rev WHERE rev.book=j.book AND rev.reversal_of=j.id AND rev.effective_at<=$2
  )
  GROUP BY f.payload->>'symbol'
  HAVING sum((f.payload->>'shares')::bigint * CASE WHEN f.payload->>'side'='buy' THEN 1 ELSE -1 END)<>0
  ORDER BY symbol LIMIT $3
 `,[bookId,session.close,maxHoldings+1]);
 if(rows.length>maxHoldings||rows.some(p=>BigInt(p.shares)<0n))return {status:'unsupported-holdings'};
 return {cashMinor,positions:rows,since:new Date(book.close_valuation_since).toISOString()};
}

async function markClose(db,scope,session,loadBars,signal){
 const snapshot=await db.transaction(tx=>readClosingLedger(tx,scope,session));
 if(snapshot.status)return snapshot.status;
 const close=Date.parse(session.close);
 const start=Math.max(Date.parse(session.open),close-finalWindowMs);
 const symbols=[...new Set([...snapshot.positions.map(row=>row.symbol),'SPY'])].sort();
 const response=await loadBars(db,symbols,{
  start:new Date(start).toISOString(),end:new Date(close-1).toISOString()
 },signal);
 const marks=closingMarks(response,symbols,start,close);
 signal.throwIfAborted();

 return db.transaction(async tx=>{
  const current=await readClosingLedger(tx,scope,session);
  if(current.status)return current.status;
  if(current.since!==snapshot.since||current.cashMinor!==snapshot.cashMinor||
     JSON.stringify(current.positions)!==JSON.stringify(snapshot.positions))return 'ledger-changed';
  if(current.positions.some(row=>!marks.has(row.symbol)))return 'missing-close-data';
  const positions=current.positions.map(({symbol,shares})=>{
   const mark=marks.get(symbol);
   return {symbol,shares,valueMinor:String(BigInt(shares)*mark.priceMinor),quoteAt:new Date(mark.at).toISOString()};
  });
  const equity=positions.reduce((total,position)=>total+BigInt(position.valueMinor),current.cashMinor);
  const benchmark=marks.get('SPY');
  signal.throwIfAborted();
  const inserted=await tx.query(`
   INSERT INTO lab_paper_valuations
    (book_id,observed_at,session_date,cash_minor,equity_minor,positions,benchmark_minor,benchmark_at,price_source,recorded_at)
   VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,clock_timestamp())
   ON CONFLICT(book_id,observed_at) DO NOTHING RETURNING observed_at
  `,[scope.bookId,session.close,session.date,String(current.cashMinor),String(equity),JSON.stringify(positions),
   benchmark?String(benchmark.priceMinor):null,benchmark?new Date(benchmark.at).toISOString():null,priceSource]);
  return inserted.rowCount?'recorded':'already-recorded';
 });
}

export async function tickCloseValuations(db,{now=new Date(),loadCalendar=alpacaCalendar,loadBars=alpacaClosingBars,
 signal=AbortSignal.timeout(35000)}={}){
 const result={inspected:0,recorded:0,waiting:0,errors:0};
 if(!(await db.query('SELECT 1 FROM lab_paper_books WHERE close_valuation_since IS NOT NULL LIMIT 1')).rowCount)return result;
 return withMarketLease(db,'paper-close-valuations',async()=>{
  const end=sessionDate(now),start=sessionDate(new Date(now.getTime()-7*86400000));
  const sessions=await exchangeCalendar(db,start,end,(a,b)=>loadCalendar(a,b,signal,db));
  const session=sessions.findLast(day=>Date.parse(day.close)<=now.getTime()-dataDelayMs);
  if(!session)return result;
  const {rows}=await db.query(`
   SELECT b.id AS "bookId",b.tenant_id AS "tenantId",b.close_valuation_since::text AS since
   FROM lab_paper_books b
   WHERE b.close_valuation_since<=$1 AND b.created_at<=$1
     AND (b.close_valuation_attempted_at IS NULL OR b.close_valuation_attempted_at<=$2)
     AND NOT EXISTS (SELECT 1 FROM lab_paper_broker_accounts a WHERE a.book_id=b.id)
     AND NOT EXISTS (SELECT 1 FROM lab_paper_valuations v WHERE v.book_id=b.id AND v.observed_at=$1)
   ORDER BY b.close_valuation_attempted_at NULLS FIRST,b.id LIMIT $3
  `,[session.close,new Date(now.getTime()-retryDelayMs),maxBooksPerTick]);
  for(const book of rows){
   if(signal.aborted)break;
   let status;
   try{status=await markClose(db,book,session,loadBars,signal);}
   catch{status='worker-error';}
   await db.query(`
    UPDATE lab_paper_books SET close_valuation_attempted_at=$3,close_valuation_status=$4
    WHERE tenant_id=$1 AND id=$2 AND close_valuation_since=$5
   `,[book.tenantId,book.bookId,now,status,book.since]);
   result.inspected++;
   if(status==='recorded')result.recorded++;
   else if(status==='worker-error')result.errors++;
   else if(status!=='already-recorded')result.waiting++;
  }
  return result;
 },{signal,waitMs:1000});
}
