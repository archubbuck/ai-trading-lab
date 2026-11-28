import {randomUUID} from 'node:crypto';
import {createPostgresLedger} from '@accelerate/data/ledger/postgres';
import {digest} from './datasets.mjs';
import {cents,dollars,fillAccounting,fillLines} from './paper-accounting.mjs';
const line=(accountId,side,amount)=>({accountId,side,amount,currency:'USD',scale:2});
const account=symbol=>'position:'+symbol;
const validSymbol=s=>typeof s==='string'&&/^[A-Z][A-Z0-9.-]{0,9}$/.test(s);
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
export async function recordFillInTransaction(db,tx,{tenantId,bookId,fill}){
 if(!fill||typeof fill.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(fill.id)||!validSymbol(fill.symbol)||typeof fill.effectiveAt!=='string'||new Date(fill.effectiveAt).toISOString()!==fill.effectiveAt)throw Error('Invalid fill identity');
 const payload={id:fill.id,symbol:fill.symbol,side:fill.side,shares:fill.shares,price:fill.price,fee:fill.fee??'0.00',effectiveAt:fill.effectiveAt};
 const fingerprint=await digest(payload),ledger=createPostgresLedger(db,bookId);

 const book=await lockBook(tx,tenantId,bookId);
 const prior=(await tx.query('SELECT fingerprint,result FROM lab_paper_fills WHERE book_id=$1 AND id=$2',[bookId,payload.id])).rows[0];
 if(prior){if(prior.fingerprint!==fingerprint)throw Error('Conflicting fill identity');return prior.result}
 if(book.halted)throw Error('Portfolio halted');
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
 return db.transaction(async tx=>{await lockBook(tx,tenantId,bookId);await tx.query('UPDATE lab_paper_books SET halted=$2 WHERE id=$1',[bookId,halted]);await tx.query('INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,$3,$4,$5)',[randomUUID(),bookId,actorId,halted,reason.trim()]);return {halted}});
}
export async function reconcilePaperBook(db,{tenantId,bookId}){return db.transaction(tx=>reconcileInTransaction(tx,{tenantId,bookId}))}
export async function reconcileInTransaction(tx,{tenantId,bookId}){
 const book=await lockBook(tx,tenantId,bookId);
 const positions=(await tx.query('SELECT symbol,shares,cost_minor FROM lab_paper_positions WHERE book_id=$1 ORDER BY symbol',[bookId])).rows;
 const checks=[];
 for(const p of positions){const actual=await balance(tx,bookId,account(p.symbol)),expected=dollars(BigInt(p.cost_minor));const qty=(await tx.query("SELECT COALESCE(sum(CASE WHEN payload->>'side'='buy' THEN (payload->>'shares')::bigint ELSE -(payload->>'shares')::bigint END),0)::text AS shares FROM lab_paper_fills WHERE book_id=$1 AND payload->>'symbol'=$2",[bookId,p.symbol])).rows[0].shares;checks.push({symbol:p.symbol,actual,expected,shares:String(p.shares),journalShares:qty,matches:actual===expected&&String(p.shares)===qty})}
 const cash=await balance(tx,bookId,'cash');
 const total=(await tx.query('SELECT COALESCE(sum(signed_units),0)::text AS units FROM accelerate_ledger_lines WHERE book=$1',[bookId])).rows[0].units;
 const opening=await balance(tx,bookId,'capital');
 const receipts=(await tx.query('SELECT payload,result FROM lab_paper_fills WHERE book_id=$1',[bookId])).rows;
 let expectedCash= -BigInt(opening.replace('.','')); const quantities=new Map();
 for(const receipt of receipts){const f=receipt.payload;const gross=cents(f.price)*BigInt(f.shares),fee=cents(f.fee);expectedCash+=f.side==='buy'?-(gross+fee):gross-fee;quantities.set(f.symbol,(quantities.get(f.symbol)??0)+(f.side==='buy'?f.shares:-f.shares));}
 const matched=checks.every(x=>x.matches)&&[...quantities].every(([symbol,shares])=>shares===Number(positions.find(p=>p.symbol===symbol)?.shares??0))&&cash===dollars(expectedCash)&&!cash.startsWith('-')&&BigInt(total)===0n;
 if(!matched&&!book.halted){await tx.query('UPDATE lab_paper_books SET halted=true WHERE id=$1',[bookId]);await tx.query("INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,'reconciliation',true,'Ledger mismatch')",[randomUUID(),bookId])}
 return {id:bookId,name:book.name,cash,expectedCash:dollars(expectedCash),positions:checks,matched,halted:book.halted||!matched};
}
