import {randomUUID} from 'node:crypto';
import {digest} from './datasets.mjs';
import {lockBook,reconcileInTransaction,recordFillInTransaction} from './paper-store.mjs';
import {cents,dollars} from './paper-accounting.mjs';
import {sessionDate} from './paper-valuation.mjs';
import {assessPaperOrder} from './paper-risk.mjs';
const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(x);
async function event(tx,bookId,id,actorId,action,reason){await tx.query('INSERT INTO lab_paper_order_events(id,book_id,order_id,actor_id,action,reason) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),bookId,id,actorId,action,reason])}
async function getOrder(tx,bookId,id){const row=(await tx.query('SELECT * FROM lab_paper_orders WHERE book_id=$1 AND id=$2 FOR UPDATE',[bookId,id])).rows[0];if(!row)throw Error('Order not found');return row}
export async function proposeOrder(db,{tenantId,bookId,actorId,order}){
 if(!actorId||!idOk(order?.id)||!/^[A-Z][A-Z0-9.-]{0,9}$/.test(order.symbol)||!['buy','sell'].includes(order.side)||!Number.isSafeInteger(order.shares)||order.shares<1||order.shares>1000000||cents(order.limitPrice)<=0n)throw Error('Invalid order');
 const payload={symbol:order.symbol,side:order.side,shares:order.shares,limitPrice:order.limitPrice,fee:'0.00'};
 const hash=await digest(payload);
 return db.transaction(async tx=>{await lockBook(tx,tenantId,bookId);const prior=(await tx.query('SELECT fingerprint,state FROM lab_paper_orders WHERE book_id=$1 AND id=$2',[bookId,order.id])).rows[0];if(prior){if(prior.fingerprint!==hash)throw Error('Conflicting order identity');return {id:order.id,state:prior.state}}
 await tx.query("INSERT INTO lab_paper_orders(book_id,id,fingerprint,payload,proposed_by,state) VALUES($1,$2,$3,$4::jsonb,$5,'proposed')",[bookId,order.id,hash,JSON.stringify(payload),actorId]);await event(tx,bookId,order.id,actorId,'proposed','Internal simulation only');return {id:order.id,state:'proposed'}});
}
// Server-only: caller must hold risk.manage; never expose to AI tools.
export async function decideOrder(db,{tenantId,bookId,actorId,id,decision,reason}){
 if(!actorId||!idOk(id)||!['approved','rejected','cancelled'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('Invalid decision');
 return db.transaction(async tx=>{await lockBook(tx,tenantId,bookId);const row=await getOrder(tx,bookId,id);if(row.state===decision)return {id,state:decision};if(row.state!=='proposed'&&!(row.state==='approved'&&decision==='cancelled'))throw Error('Invalid order transition');if(decision==='approved'&&row.proposed_by===actorId)throw Error('Independent approval required');await tx.query('UPDATE lab_paper_orders SET state=$3 WHERE book_id=$1 AND id=$2',[bookId,id,decision]);await event(tx,bookId,id,actorId,decision,reason.trim());return {id,state:decision}});
}
// Internal simulation only. Quotes and clock MUST come from a trusted server adapter.
// Opening/peak marks must be established by a separate trusted valuation process.
// No HTTP route or external broker call is exposed here.
export async function simulateApprovedOrder(db,{tenantId,bookId,actorId,id,quotes,now=new Date()}){
 if(!actorId||!idOk(id))throw Error('Invalid execution identity');
 return db.transaction(async tx=>{
 const book=await lockBook(tx,tenantId,bookId),row=await getOrder(tx,bookId,id);
 if(row.state==='simulated'){const prior=(await tx.query('SELECT result FROM lab_paper_fills WHERE book_id=$1 AND id=$2',[bookId,'order:'+id])).rows[0];if(!prior)throw Error('Missing fill receipt');return {state:'simulated',result:prior.result}}
 if(row.state!=='approved')throw Error('Approval required');
 const reject=async reason=>{await event(tx,bookId,id,actorId,'risk-denied',reason);return {state:'approved',allowed:false,reason}};
 if(book.halted)return reject('HALTED');
 const reconciliation=await reconcileInTransaction(tx,{tenantId,bookId});if(!reconciliation.matched)return reject('RECONCILIATION_REQUIRED');
 const marks=(await tx.query('SELECT peak_equity,day_opening_equity,session_date::text AS session_date FROM lab_paper_risk_marks WHERE book_id=$1',[bookId])).rows[0];
 const session=sessionDate(now);
 const hours=(await tx.query('SELECT open_at,close_at FROM lab_market_sessions WHERE session_date=$1',[session])).rows[0];
 if(!hours||now.getTime()<Date.parse(hours.open_at)||now.getTime()>=Date.parse(hours.close_at))return reject('SESSION_UNAVAILABLE');
 if(!marks||marks.session_date!==session)return reject('RISK_MARKS_REQUIRED');
 const positions=reconciliation.positions.map(p=>({symbol:p.symbol,shares:Number(p.shares)}));
 let equity=cents(reconciliation.cash);
 try{for(const p of positions)if(p.shares)equity+=BigInt(p.shares)*cents(quotes[p.symbol].price)}catch{return reject('STALE_QUOTE')}
 const peak=cents(marks.peak_equity)>equity?cents(marks.peak_equity):equity;
 const order=row.payload;
 const risk=assessPaperOrder({halted:false,approved:true,reconciled:true,cash:reconciliation.cash,equity:dollars(equity),peakEquity:dollars(peak),dayOpeningEquity:marks.day_opening_equity,positions,order,quotes,now});
 if(!risk.allowed)return reject(risk.reason);
 const price=quotes[order.symbol].price;
 if(order.side==='sell'&&cents(price)<cents(order.limitPrice))return reject('LIMIT_ABOVE_QUOTE');
 const result=await recordFillInTransaction(db,tx,{tenantId,bookId,fill:{...order,id:'order:'+id,price,effectiveAt:now.toISOString()}});
 await tx.query("UPDATE lab_paper_orders SET state='simulated' WHERE book_id=$1 AND id=$2",[bookId,id]);
 await tx.query('UPDATE lab_paper_risk_marks SET peak_equity=$2,marked_at=$3 WHERE book_id=$1',[bookId,dollars(peak),now.toISOString()]);
 await event(tx,bookId,id,actorId,'simulated','Risk checks passed; internal simulation');
 return {state:'simulated',result};
 });
}
