import {paperSignalOrderId,readPaperSignal,validatePaperSignal} from './paper-signal-proposals.mjs';
import {randomUUID} from 'node:crypto';
import {digest} from './datasets.mjs';
import {lockBook,reconcileInTransaction,recordFillInTransaction} from './paper-store.mjs';
import {cents,dollars} from './paper-accounting.mjs';
import {markedEquity,sessionDate} from './paper-valuation.mjs';
import {assessPaperOrder,assessPaperProposal} from './paper-risk.mjs';
const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(x);
async function event(tx,bookId,id,actorId,action,reason){await tx.query('INSERT INTO lab_paper_order_events(id,book_id,order_id,actor_id,action,reason) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),bookId,id,actorId,action,reason])}
async function getOrder(tx,bookId,id){const row=(await tx.query('SELECT * FROM lab_paper_orders WHERE book_id=$1 AND id=$2 FOR UPDATE',[bookId,id])).rows[0];if(!row)throw Error('Order not found');return row}
export async function proposeOrder(db,{tenantId,bookId,actorId,order,quotes,now,signalEvidence}){
 if(!actorId||!idOk(order?.id)||!/^[A-Z][A-Z0-9.-]{0,9}$/.test(order.symbol)||!['buy','sell'].includes(order.side)||!Number.isSafeInteger(order.shares)||order.shares<1||order.shares>1000000||cents(order.limitPrice)<=0n)throw Error('Invalid order');
 if(order.id.startsWith('signal-')&&!signalEvidence)throw Error('Reserved scheduled signal order ID');
 const payload={symbol:order.symbol,side:order.side,shares:order.shares,limitPrice:order.limitPrice,fee:'0.00',...(signalEvidence?{signalEvidence}:{})};
 const hash=await digest(payload);
 return db.transaction(async tx=>{const book=await lockBook(tx,tenantId,bookId);const prior=(await tx.query('SELECT fingerprint,state FROM lab_paper_orders WHERE book_id=$1 AND id=$2',[bookId,order.id])).rows[0];if(prior){if(prior.fingerprint!==hash)throw Error('Conflicting order identity');return {id:order.id,state:prior.state}}
 const stamp=now??new Date();
 if(signalEvidence){
  const source=await validatePaperSignal(tx,{tenantId,bookId,order:payload,now:stamp});
  if(!source.allowed)return source;
 }
 const risk=await evaluateBookOrder(tx,book,{tenantId,bookId,order:payload,quotes,now:stamp,approved:false});
 if(!risk.allowed)return risk;
 await tx.query("INSERT INTO lab_paper_orders(book_id,id,fingerprint,payload,proposed_by,state) VALUES($1,$2,$3,$4::jsonb,$5,'proposed')",[bookId,order.id,hash,JSON.stringify(payload),actorId]);await event(tx,bookId,order.id,actorId,'proposed',signalEvidence?'Scheduled signal '+signalEvidence:'Internal simulation only');return {id:order.id,state:'proposed'}});
}
// Server-only: caller must hold risk.manage; never expose to AI tools.
export async function decideOrder(db,{tenantId,bookId,actorId,id,decision,reason}){
 if(!actorId||!idOk(id)||!['approved','rejected','cancelled'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('Invalid decision');
 return db.transaction(async tx=>{
  await lockBook(tx,tenantId,bookId);
  const row=await getOrder(tx,bookId,id);
  if(decision==='approved'&&row.proposed_by===actorId)throw Error('Independent approval required');
  if(decision==='cancelled'&&(await tx.query('SELECT 1 FROM lab_paper_dispatches WHERE book_id=$1 AND order_id=$2 AND finished_at IS NULL UNION ALL SELECT 1 FROM lab_paper_broker_orders WHERE book_id=$1 AND order_id=$2',[bookId,id])).rowCount)throw Error('Linked paper order requires broker cancellation');
  if(row.state===decision)return {id,state:decision};
  if(row.state!=='proposed'&&!(row.state==='approved'&&decision==='cancelled'))throw Error('Invalid order transition');
  await tx.query('UPDATE lab_paper_orders SET state=$3 WHERE book_id=$1 AND id=$2',[bookId,id,decision]);
  await event(tx,bookId,id,actorId,decision,reason.trim());
  return {id,state:decision};
 });
}
// Internal simulation only. Quotes and clock MUST come from a trusted server adapter.
// Opening/peak marks must be established by a separate trusted valuation process.
export async function simulateApprovedOrder(db,{tenantId,bookId,actorId,id,quotes,now}){
 if(!actorId||!idOk(id))throw Error('Invalid execution identity');
 return db.transaction(async tx=>{
 const book=await lockBook(tx,tenantId,bookId),row=await getOrder(tx,bookId,id);
 if((await tx.query('SELECT 1 FROM lab_paper_broker_accounts WHERE book_id=$1',[bookId])).rowCount)throw Error('Mapped paper portfolios cannot simulate orders');
 if(row.state==='simulated'){
  const prior=(await tx.query(`
   SELECT f.result,r.id AS reversal_id FROM lab_paper_fills f
   LEFT JOIN accelerate_ledger_journals r ON r.book=f.book_id AND r.reversal_of='fill:'||f.id
   WHERE f.book_id=$1 AND f.id=$2
  `,[bookId,'order:'+id])).rows[0];
  if(!prior)throw Error('Missing fill receipt');
  return prior.reversal_id?{state:'reversed',reversalId:prior.reversal_id}:{state:'simulated',result:prior.result};
 }
 if(row.state!=='approved')throw Error('Approval required');
 const reject=async reason=>{await event(tx,bookId,id,actorId,'risk-denied',reason);return {state:'approved',allowed:false,reason}};
 const stamp=now??new Date();
 const order=row.payload;
 if(order.signalEvidence){
  const source=await validatePaperSignal(tx,{tenantId,bookId,order,now:stamp});
  if(!source.allowed)return reject(source.reason);
 }
 const risk=await evaluateBookOrder(tx,book,{tenantId,bookId,order,quotes,now:stamp,approved:true});
 if(!risk.allowed)return reject(risk.reason);
 const price=quotes[order.symbol].price;
 const result=await recordFillInTransaction(db,tx,{tenantId,bookId,fill:{...order,id:'order:'+id,price,effectiveAt:stamp.toISOString()}});
 await tx.query("UPDATE lab_paper_orders SET state='simulated' WHERE book_id=$1 AND id=$2",[bookId,id]);
 await tx.query('UPDATE lab_paper_risk_marks SET peak_equity=$2,marked_at=$3 WHERE book_id=$1',[bookId,risk.peak,stamp.toISOString()]);
 await event(tx,bookId,id,actorId,'simulated','Risk checks passed; internal simulation');
 return {state:'simulated',result};
 });
}

export async function evaluateBookOrder(tx,book,{tenantId,bookId,order,quotes,now,approved}){
 const deny=reason=>({allowed:false,reason});
 if(book.halted)return deny('HALTED');
 const reconciliation=await reconcileInTransaction(tx,{tenantId,bookId});
 if(!reconciliation.matched)return deny('RECONCILIATION_REQUIRED');
 const marks=(await tx.query('SELECT peak_equity,day_opening_equity,session_date::text AS session_date,marked_at FROM lab_paper_risk_marks WHERE book_id=$1',[bookId])).rows[0];
 const session=sessionDate(now);
 const hours=(await tx.query('SELECT open_at,close_at FROM lab_market_sessions WHERE session_date=$1',[session])).rows[0];
 if(!hours||now.getTime()<Date.parse(hours.open_at)||now.getTime()>=Date.parse(hours.close_at))return deny('SESSION_UNAVAILABLE');
 if(!marks||marks.session_date!==session||Date.parse(marks.marked_at)>now.getTime())return deny('RISK_MARKS_REQUIRED');
 const positions=reconciliation.positions.map(p=>({symbol:p.symbol,shares:Number(p.shares)}));
 let equity;
 try{equity=markedEquity(reconciliation.cash,positions,quotes,now)}catch{return deny('STALE_QUOTE')}
 const peak=cents(marks.peak_equity)>equity?cents(marks.peak_equity):equity;
 const input={halted:false,approved,reconciled:true,cash:reconciliation.cash,equity:dollars(equity),peakEquity:dollars(peak),dayOpeningEquity:marks.day_opening_equity,positions,order,quotes,now};
 const risk=approved?assessPaperOrder(input):assessPaperProposal(input);
 if(!risk.allowed)return risk;
 if(order.side==='sell'&&cents(quotes[order.symbol].price)<cents(order.limitPrice))return deny('LIMIT_ABOVE_QUOTE');
 return {...risk,peak:dollars(peak)};
}

export async function proposeFromPaperSignal(db,scope,{evidenceId,shares,limitPrice,quotes,now=new Date()}){
 const signal=await readPaperSignal(db,scope.tenantId,evidenceId);
 if(!signal)return {allowed:false,reason:'SIGNAL_NOT_FOUND'};
 const id=await paperSignalOrderId(scope.bookId,signal);
 // Existing proposals retain their side across retries, even after a fill.
 const {rows:[row]}=await db.query(`
   SELECT o.payload FROM lab_paper_orders o JOIN lab_paper_books b ON b.id=o.book_id
   WHERE b.tenant_id=$1 AND b.id=$2 AND o.id=$3
 `,[scope.tenantId,scope.bookId,id]);
 const {rows:[position]}=await db.query(`
   SELECT p.shares FROM lab_paper_positions p JOIN lab_paper_books b ON b.id=p.book_id
   WHERE b.tenant_id=$1 AND b.id=$2 AND p.symbol=$3
 `,[scope.tenantId,scope.bookId,signal.symbol]);
 const holding=BigInt(position?.shares??0)>0n;
 const side=row?.payload.side??(holding?signal.holding:signal.flat);
 if(side==='hold')return {allowed:false,reason:'SIGNAL_HAS_NO_ORDER'};
 return proposeOrder(db,{...scope,order:{id,symbol:signal.symbol,side,shares,limitPrice},quotes,now,signalEvidence:evidenceId});
}
