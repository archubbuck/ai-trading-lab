import {randomUUID} from 'node:crypto';
import {createPostgresLedger} from '@accelerate/data/ledger/postgres';
import {reverseJournal} from '@accelerate/data/ledger';
import {digest} from './datasets.mjs';
import {cents,dollars,fillAccounting,fillLines} from './paper-accounting.mjs';
const line=(accountId,side,amount)=>({accountId,side,amount,currency:'USD',scale:2});
const account=symbol=>'position:'+symbol;
const validSymbol=s=>typeof s==='string'&&/^[A-Z][A-Z0-9.-]{0,9}$/.test(s);
const validFillId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
export async function lockBook(tx,tenantId,id){
 const row=(await tx.query('SELECT * FROM lab_paper_books WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,id])).rows[0];
 if(!row)throw Error('Portfolio not found');return row;
}
export async function balance(tx,book,id){
 const r=(await tx.query('SELECT COALESCE(sum(signed_units),0)::text AS units FROM accelerate_ledger_lines WHERE book=$1 AND account_id=$2',[book,id])).rows[0];
 return dollars(BigInt(r.units));
}
async function ensureAccount(tx,book,id){
 await tx.query("INSERT INTO accelerate_ledger_accounts(book,id,currency,scale) VALUES($1,$2,'USD',2) ON CONFLICT DO NOTHING",[book,id]);
}
export async function createPaperBook(db,{tenantId,name,capital,now=new Date()}){
 if(!tenantId||typeof name!=='string'||!name.trim()||name.length>100||cents(capital)<=0n)throw Error('Invalid portfolio');
 const id=randomUUID(),ledger=createPostgresLedger(db,id);
 return db.transaction(async tx=>{
 await tx.query('INSERT INTO lab_paper_books(id,tenant_id,name) VALUES($1,$2,$3)',[id,tenantId,name.trim()]);
 await tx.query('INSERT INTO accelerate_ledger_books(book) VALUES($1)',[id]);
 for(const a of ['cash','capital','realized'])await ensureAccount(tx,id,a);
 await ledger.bind(tx).post({id:'opening',idempotencyKey:'opening',effectiveAt:now.toISOString(),lines:[line('cash','debit',capital),line('capital','credit',capital)]});
 return {id,name:name.trim(),halted:true,cash:capital};
 });
}
// Internal simulator/reconciliation primitive only. No external order API.
export async function recordSimulatedFill(db,{tenantId,bookId,fill}){return db.transaction(tx=>recordFillInTransaction(db,tx,{tenantId,bookId,fill}))}
// Internal transaction primitive; callers must enforce order authorization and risk before use.
export async function recordFillInTransaction(db,tx,input){
 if(typeof input.fill?.id==='string'&&input.fill.id.startsWith('broker:'))throw Error('Broker fill IDs require verified activity');
 return writeFillInTransaction(db,tx,input,false);
}
// Posts previously executed, validated broker activity to the ledger of a mapped book.
// The caller must hold the book lock and validate the linked paper order and activity.
export async function recordBrokerFillInTransaction(db,tx,input){
 if(typeof input.fill?.id!=='string'||!input.fill.id.startsWith('broker:'))throw Error('Expected broker fill ID');
 return writeFillInTransaction(db,tx,input,true);
}
async function writeFillInTransaction(db,tx,{tenantId,bookId,fill},external){
 if(!fill||!validFillId(fill.id)||!validSymbol(fill.symbol)||typeof fill.effectiveAt!=='string'||new Date(fill.effectiveAt).toISOString()!==fill.effectiveAt)throw Error('Invalid fill identity');
 const payload={id:fill.id,symbol:fill.symbol,side:fill.side,shares:fill.shares,price:fill.price,fee:fill.fee??'0.00',effectiveAt:fill.effectiveAt};
 const fingerprint=await digest(payload),ledger=createPostgresLedger(db,bookId);

 const book=await lockBook(tx,tenantId,bookId);
 const prior=(await tx.query('SELECT fingerprint,result FROM lab_paper_fills WHERE book_id=$1 AND id=$2',[bookId,payload.id])).rows[0];
 if(prior){if(prior.fingerprint!==fingerprint)throw Error('Conflicting fill identity');return prior.result}
 if(!external&&(book.halted||(await tx.query('SELECT 1 FROM lab_paper_broker_accounts WHERE book_id=$1',[bookId])).rowCount))throw Error('Portfolio halted or mapped to a broker');
 const p=(await tx.query('SELECT shares,cost_minor FROM lab_paper_positions WHERE book_id=$1 AND symbol=$2',[bookId,payload.symbol])).rows[0];
 const result=fillAccounting({...payload,cash:await balance(tx,bookId,'cash'),positionShares:Number(p?.shares??0),costMinor:p?.cost_minor??'0'});
 await ensureAccount(tx,bookId,account(payload.symbol));
 await ledger.bind(tx).post({id:'fill:'+payload.id,idempotencyKey:'fill:'+payload.id,effectiveAt:payload.effectiveAt,lines:fillLines(payload.side,account(payload.symbol),result)});
 await tx.query('INSERT INTO lab_paper_positions(book_id,symbol,shares,cost_minor) VALUES($1,$2,$3,$4) ON CONFLICT(book_id,symbol) DO UPDATE SET shares=EXCLUDED.shares,cost_minor=EXCLUDED.cost_minor',[bookId,payload.symbol,result.shares,result.costMinor]);
 await tx.query('INSERT INTO lab_paper_fills(book_id,id,fingerprint,payload,result) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',[bookId,payload.id,fingerprint,JSON.stringify(payload),JSON.stringify(result)]);
 return result;
}
export async function setPaperHalt(db,{tenantId,bookId,actorId,halted,reason}){
 if(typeof halted!=='boolean'||!actorId||typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('Invalid halt decision');
 return db.transaction(async tx=>{await lockBook(tx,tenantId,bookId);
 if(!halted&&(await tx.query('SELECT 1 FROM lab_paper_broker_accounts WHERE tenant_id=$1 AND book_id=$2',[tenantId,bookId])).rowCount)throw Error('Mapped paper portfolios cannot resume internal simulation');
 await tx.query('UPDATE lab_paper_books SET halted=$2 WHERE id=$1',[bookId,halted]);await tx.query('INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,$3,$4,$5)',[randomUUID(),bookId,actorId,halted,reason.trim()]);return {halted}});
}
export async function reversePaperFill(db,{tenantId,bookId,fillId,actorId,reason,now}){
 if(typeof fillId==='string'&&fillId.startsWith('broker:'))throw Error('Broker executions require broker-side correction');
 if(!validFillId(fillId)||typeof actorId!=='string'||!actorId||typeof reason!=='string'||!reason.trim())throw Error('Invalid reversal');
 const reference=JSON.stringify({actorId,reason:reason.trim()});
 if(reference.length>1024)throw Error('Invalid reversal reason');
 return db.transaction(async tx=>{
  const book=await lockBook(tx,tenantId,bookId);
  const journalId='fill:'+fillId,reversalId='reverse:'+fillId;
  const prior=(await tx.query('SELECT body FROM accelerate_ledger_journals WHERE book=$1 AND reversal_of=$2',[bookId,journalId])).rows[0]?.body;
  if(prior){
   if(prior.reference!==reference)throw Error('Fill already reversed');
   return {id:prior.id,fillId};
  }
  if(!book.halted)throw Error('Halt the portfolio before reversing a fill');
  if(!(await reconcileInTransaction(tx,{tenantId,bookId})).matched)throw Error('Reconciliation required');
  const {rows}=await tx.query(`
   SELECT f.id,f.payload,f.result,j.body
   FROM lab_paper_fills f JOIN accelerate_ledger_journals j ON j.book=f.book_id AND j.id='fill:'||f.id
   WHERE f.book_id=$1 AND NOT EXISTS (
    SELECT 1 FROM accelerate_ledger_journals r WHERE r.book=j.book AND r.reversal_of=j.id
   )
   ORDER BY j.sequence DESC LIMIT 1
  `,[bookId]);
  const fill=rows[0];
  if(fill?.id!==fillId)throw Error('Only the latest active fill can be reversed');
  const {side,symbol,shares}=fill.payload;
  const {costMinor,gross,fee,basisReleased}=fill.result;
  const priorShares=BigInt(fill.result.shares)+BigInt(side==='buy'?-shares:shares);
  const priorCost=BigInt(costMinor)+(side==='buy'?-(cents(gross)+cents(fee)):cents(basisReleased));
  if(priorShares<0n||priorCost<0n)throw Error('Invalid reversal basis');
  const reversed=reverseJournal(fill.body,{id:reversalId,idempotencyKey:reversalId,effectiveAt:(now??new Date()).toISOString(),reference});
  await createPostgresLedger(db,bookId).bind(tx).post(reversed);
  await tx.query('UPDATE lab_paper_positions SET shares=$3,cost_minor=$4 WHERE book_id=$1 AND symbol=$2',[bookId,symbol,String(priorShares),String(priorCost)]);
  if(!(await reconcileInTransaction(tx,{tenantId,bookId})).matched)throw Error('Reversal failed reconciliation');
  return {id:reversalId,fillId};
 });
}
export async function reconcilePaperBook(db,{tenantId,bookId}){return db.transaction(tx=>reconcileInTransaction(tx,{tenantId,bookId}))}
export async function reconcileInTransaction(tx,{tenantId,bookId}){
 const book=await lockBook(tx,tenantId,bookId);
 const positions=(await tx.query('SELECT symbol,shares,cost_minor FROM lab_paper_positions WHERE book_id=$1 ORDER BY symbol',[bookId])).rows;
 const cash=await balance(tx,bookId,'cash');
 const total=(await tx.query('SELECT COALESCE(sum(signed_units),0)::text AS units FROM accelerate_ledger_lines WHERE book=$1',[bookId])).rows[0].units;
 const opening=await balance(tx,bookId,'capital');
 const receipts=(await tx.query(`
  SELECT f.payload FROM lab_paper_fills f
  WHERE f.book_id=$1 AND NOT EXISTS (
   SELECT 1 FROM accelerate_ledger_journals j WHERE j.book=f.book_id AND j.reversal_of='fill:'||f.id
  )
 `,[bookId])).rows;
 let expectedCash= -BigInt(opening.replace('.','')); const quantities=new Map();
 for(const {payload:f} of receipts){
  const shares=BigInt(f.shares),gross=cents(f.price)*shares,fee=cents(f.fee);
  expectedCash+=f.side==='buy'?-(gross+fee):gross-fee;
  quantities.set(f.symbol,(quantities.get(f.symbol)??0n)+(f.side==='buy'?shares:-shares));
 }
 const checks=[];
 for(const p of positions){
  const actual=await balance(tx,bookId,account(p.symbol)),expected=dollars(BigInt(p.cost_minor));
  const shares=String(p.shares),journalShares=String(quantities.get(p.symbol)??0n);
  checks.push({symbol:p.symbol,actual,expected,shares,journalShares,matches:actual===expected&&shares===journalShares});
  quantities.delete(p.symbol);
 }
 const matched=checks.every(x=>x.matches)&&[...quantities.values()].every(shares=>shares===0n)&&cash===dollars(expectedCash)&&!cash.startsWith('-')&&BigInt(total)===0n;
 if(!matched&&!book.halted){await tx.query('UPDATE lab_paper_books SET halted=true WHERE id=$1',[bookId]);await tx.query("INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,'reconciliation',true,'Ledger mismatch')",[randomUUID(),bookId])}
 return {id:bookId,name:book.name,cash,expectedCash:dollars(expectedCash),positions:checks,matched,halted:book.halted||!matched};
}
