import {createHttpClient} from '@accelerate/http/client';
import {createRateLimiter} from '@accelerate/http/rate-limit';
import {createPostgresQuotaStore} from '@accelerate/http/rate-limit/postgres';
import {providerGuard} from './market-coordination.mjs';
import {lockBook,reconcileInTransaction} from './paper-store.mjs';
import {cents,dollars} from './paper-accounting.mjs';
import {paperRiskPolicy} from './paper-risk.mjs';
const dateKey=now=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day};
export const sessionDate=dateKey;
export function normalizeQuotes(raw,symbols,now=new Date(),optional=[]){
 if(!raw?.quotes||typeof raw.quotes!=='object')throw Error('Quotes unavailable');
 const result=Object.create(null);
 for(const symbol of symbols){
 try{
 const q=raw.quotes[symbol],age=now.getTime()-Date.parse(q?.t);
 if(!q||!Number.isFinite(q.ap)||!Number.isFinite(q.bp)||q.bp<=0||q.ap<q.bp||q.ap>1000000||!Number.isFinite(age)||age<0||age>paperRiskPolicy.maxQuoteAgeMs)throw Error('Invalid or stale quote');
 // Midpoint is a simulation mark, not an executable market price.
 const midpoint=((q.ap+q.bp)/2).toFixed(2);
 if(cents(midpoint)<=0n)throw Error('Invalid quote');
 result[symbol]={price:midpoint,at:new Date(q.t).toISOString(),bid:q.bp.toFixed(2),ask:q.ap.toFixed(2)};
 }catch(error){if(!optional.includes(symbol))throw error}
 }
 return result;
}
export async function loadPaperQuotes(db,symbols,signal,now=new Date(),optional=[]){
 const unique=[...new Set(symbols)].sort();
 if(!db||unique.length>9||unique.some(s=>typeof s!=='string'||!/^[A-Z][A-Z0-9.-]{0,9}$/.test(s)))throw Error('Invalid quote universe');
 if(!unique.length)return Object.create(null);
 const key=process.env.ALPACA_API_KEY_ID,secret=process.env.ALPACA_API_SECRET_KEY;
 if(!key||!secret)throw Error('Market credentials unavailable');
 const limiter=createRateLimiter(createPostgresQuotaStore(db));
 const client=createHttpClient({baseUrl:'https://data.alpaca.markets',timeoutMs:7000,maxResponseBytes:2000000,fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})});
 return providerGuard(db,'alpaca',async()=>{
 const permit=await limiter.consume({partition:'alpaca',rules:[{scope:'historical',algorithm:'sliding-window',limit:150,periodMs:60000}]});if(!permit.allowed)throw Error('Provider quota unavailable');
 const response=await client.send({method:'GET',url:'/v2/stocks/quotes/latest?'+new URLSearchParams({symbols:unique.join(','),feed:'iex'}),signal,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json'}});
 if(response.status!==200){const e=Error('Quote retrieval failed');e.rateLimited=response.status===429;e.retryable=response.status>=500;throw e}
 return normalizeQuotes(response.body,unique,new Date(Math.max(now.getTime(),Date.now())),optional);
 });
}
export function markedEquity(cash,positions,quotes,now){
 let value=cents(cash);
 for(const p of positions){const shares=Number(p.shares);if(!Number.isSafeInteger(shares)||shares<0)throw Error('Invalid holdings');if(!shares)continue;const q=Object.hasOwn(quotes,p.symbol)?quotes[p.symbol]:null,age=now.getTime()-Date.parse(q?.at);if(!q||!Number.isFinite(age)||age<0||age>paperRiskPolicy.maxQuoteAgeMs||cents(q.price)<=0n)throw Error('Invalid or stale quote');value+=BigInt(shares)*cents(q.price)}
 return value;
}
// Internal trusted valuation operation. Establish the first observed session mark;
// subsequent valuations never reset the same day's loss baseline.
export async function markPaperBook(db,{tenantId,bookId,loadQuotes=loadPaperQuotes,now=new Date(),clock=()=>new Date(),signal=AbortSignal.timeout(20000)}){
 return db.transaction(async tx=>{
 const book=await lockBook(tx,tenantId,bookId);
 const session=dateKey(now);
 const hours=(await tx.query('SELECT open_at,close_at FROM lab_market_sessions WHERE session_date=$1',[session])).rows[0];
 if(!hours||now.getTime()<Date.parse(hours.open_at)||now.getTime()>=Date.parse(hours.close_at))return {marked:false,reason:'SESSION_UNAVAILABLE'};
 const reconciliation=await reconcileInTransaction(tx,{tenantId,bookId});
 if(!reconciliation.matched)return {marked:false,reason:'RECONCILIATION_REQUIRED'};
 const symbols=reconciliation.positions.filter(p=>Number(p.shares)>0).map(p=>p.symbol);
 let quotes;
 try{quotes=await loadQuotes(db,[...new Set([...symbols,'SPY'])],signal,now,symbols.includes('SPY')?[]:['SPY'])}
 catch(error){if(symbols.length)throw error;quotes={}}
 signal.throwIfAborted();
 const stamp=new Date(Math.max(now.getTime(),clock().getTime()));
 if(stamp.getTime()>=Date.parse(hours.close_at))return {marked:false,reason:'SESSION_ENDED'};
 const equity=markedEquity(reconciliation.cash,reconciliation.positions,quotes,stamp);
 const exposure=reconciliation.positions.filter(p=>Number(p.shares)>0).map(p=>({
  symbol:p.symbol,shares:String(p.shares),valueMinor:String(BigInt(p.shares)*cents(quotes[p.symbol].price)),quoteAt:quotes[p.symbol].at
 }));
 const benchmark=quotes.SPY;
 const benchmarkAge=stamp.getTime()-Date.parse(benchmark?.at);
 const benchmarkCurrent=Number.isFinite(benchmarkAge)&&benchmarkAge>=0&&benchmarkAge<=paperRiskPolicy.maxQuoteAgeMs;
 const old=(await tx.query('SELECT peak_equity,day_opening_equity,session_date::text AS session_date,marked_at FROM lab_paper_risk_marks WHERE book_id=$1',[bookId])).rows[0];
 if(old&&Date.parse(old.marked_at)>stamp.getTime())throw Error('Out of order valuation');
 const peak=old&&cents(old.peak_equity)>equity?cents(old.peak_equity):equity;
 const opening=old?.session_date===session?cents(old.day_opening_equity):equity;
 const recorded=await tx.query(`
  INSERT INTO lab_paper_valuations(book_id,observed_at,session_date,cash_minor,equity_minor,positions,benchmark_minor,benchmark_at)
  VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(book_id,observed_at) DO NOTHING RETURNING observed_at
 `,[bookId,stamp.toISOString(),session,String(cents(reconciliation.cash)),String(equity),JSON.stringify(exposure),benchmarkCurrent?String(cents(benchmark.price)):null,benchmarkCurrent?benchmark.at:null]);
 if(!recorded.rowCount)return {marked:false,reason:'DUPLICATE_VALUATION'};
 await tx.query('INSERT INTO lab_paper_risk_marks(book_id,peak_equity,day_opening_equity,session_date,marked_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(book_id) DO UPDATE SET peak_equity=EXCLUDED.peak_equity,day_opening_equity=EXCLUDED.day_opening_equity,session_date=EXCLUDED.session_date,marked_at=EXCLUDED.marked_at',[bookId,dollars(peak),dollars(opening),session,stamp.toISOString()]);
 return {marked:true,equity:dollars(equity),peakEquity:dollars(peak),dayOpeningEquity:dollars(opening),session,halted:book.halted};
 });
}
