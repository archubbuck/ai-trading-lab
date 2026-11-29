import { randomUUID } from 'node:crypto';
import { lockBook,reconcileInTransaction } from './paper-store.mjs';
import { cents } from './paper-accounting.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isUuid=value=>typeof value==='string'&&uuid.test(value);
const symbolPattern=/^[A-Z][A-Z0-9.-]{0,9}$/;

export class BrokerMappingError extends Error {
  constructor(message,status=400) {
    super(message);
    this.status=status;
  }
}

export async function mapPaperBrokerAccount(db,{tenantId,bookId,accountId}) {
  if (typeof tenantId!=='string' || !tenantId.trim() || tenantId.length>200 ||
      !isUuid(bookId) || !isUuid(accountId)) throw new BrokerMappingError('Valid tenant, portfolio and paper account are required.');
  return db.transaction(async tx=>{
    const book=await lockBook(tx,tenantId,bookId);
    if (!book.halted) throw new BrokerMappingError('Halt the portfolio before mapping it.',409);
    await tx.query(`
      INSERT INTO lab_paper_broker_accounts(tenant_id,book_id,account_id) VALUES($1,$2,$3)
      ON CONFLICT DO NOTHING
    `,[tenantId,bookId,accountId]);
    const {rows}=await tx.query('SELECT account_id FROM lab_paper_broker_accounts WHERE tenant_id=$1 AND book_id=$2',[tenantId,bookId]);
    if (rows[0]?.account_id!==accountId) throw new BrokerMappingError('This portfolio or account already has a different mapping.',409);
    return {mapped:true};
  });
}

function brokerCash(value) {
  if (typeof value!=='string' || !/^(0|[1-9]\d{0,8})(?:\.\d{1,2}0*)?$/.test(value)) return null;
  const [whole,fraction='']=value.split('.');
  return cents(whole+'.'+fraction.slice(0,2).padEnd(2,'0'));
}

function brokerPositions(rows) {
  if (!Array.isArray(rows) || rows.length>10000) return null;
  const positions=new Map();
  for (const row of rows) {
    if (typeof row.symbol!=='string' || !symbolPattern.test(row.symbol) || row.assetClass!=='us_equity' ||
        row.side!=='long' || typeof row.qty!=='string' || !/^\d{1,12}(?:\.0{1,12})?$/.test(row.qty) ||
        positions.has(row.symbol)) return null;
    positions.set(row.symbol,BigInt(row.qty.split('.')[0]));
  }
  return positions;
}

export function compareBrokerSnapshot(internal,snapshot,accountId) {
  if (snapshot?.account?.id!==accountId) return ['BROKER_ACCOUNT_MISMATCH'];
  const result=[];
  if (snapshot.account.currency!=='USD') result.push('BROKER_CURRENCY_UNSUPPORTED');
  else {
    const cash=brokerCash(snapshot.account.cash);
    if (cash===null) result.push('BROKER_CASH_UNSUPPORTED');
    else if (cash!==cents(internal.cash)) result.push('CASH_MISMATCH');
  }
  const actual=brokerPositions(snapshot.positions);
  if (!actual) result.push('BROKER_HOLDINGS_UNSUPPORTED');
  else {
    const expected=new Map(internal.positions.map(row=>[row.symbol,BigInt(row.shares)]));
    const symbols=new Set([...expected.keys(),...actual.keys()]);
    if ([...symbols].some(symbol=>(expected.get(symbol)??0n)!==(actual.get(symbol)??0n))) {
      result.push('POSITIONS_MISMATCH');
    }
  }
  if (snapshot.openOrderCount!==0) result.push('BROKER_OPEN_ORDERS_UNRECONCILED');
  return result;
}

export async function readBrokerReconciliation(db,{tenantId,bookId}) {
  if (!isUuid(bookId)) throw new BrokerMappingError('Invalid portfolio.');
  const {rows}=await db.query(`
    SELECT EXISTS(SELECT 1 FROM lab_paper_broker_accounts a WHERE a.tenant_id=b.tenant_id AND a.book_id=b.id) AS mapped,
      (SELECT checks FROM lab_paper_broker_checks c WHERE c.tenant_id=b.tenant_id AND c.book_id=b.id
        ORDER BY c.checked_at DESC,c.id DESC LIMIT 1) AS latest
    FROM lab_paper_books b WHERE b.tenant_id=$1 AND b.id=$2
  `,[tenantId,bookId]);
  if (!rows.length) throw new BrokerMappingError('Portfolio not found.',404);
  return rows[0];
}

export async function reconcilePaperBroker(db,{tenantId,bookId,requestId,actorId},{observer,clock=()=>new Date()}={}) {
  if (!isUuid(bookId) || !isUuid(requestId) || !actorId) throw new BrokerMappingError('Valid reconciliation request required.');
  if (!observer) throw new BrokerMappingError('Paper reconciliation disabled.',503);
  return db.transaction(async tx=>{
    // The book lock keeps the local ledger stable through the read-only broker snapshot.
    await lockBook(tx,tenantId,bookId);
    const {rows}=await tx.query('SELECT account_id FROM lab_paper_broker_accounts WHERE tenant_id=$1 AND book_id=$2',[tenantId,bookId]);
    if (!rows[0]) throw new BrokerMappingError('This portfolio has no paper account mapping.',409);
    const prior=await tx.query('SELECT checks FROM lab_paper_broker_checks WHERE tenant_id=$1 AND book_id=$2 AND id=$3',[tenantId,bookId,requestId]);
    if (prior.rows.length) return prior.rows[0].checks;

    const internal=await reconcileInTransaction(tx,{tenantId,bookId});
    let reasons=internal.matched?[]:['LOCAL_LEDGER_MISMATCH'];
    if (internal.matched) {
      try { reasons=compareBrokerSnapshot(internal,await observer.snapshot(rows[0].account_id),rows[0].account_id); }
      catch { reasons=['BROKER_SNAPSHOT_UNAVAILABLE']; }
    }
    if (reasons.length) {
      const stopped=await tx.query('UPDATE lab_paper_books SET halted=true WHERE tenant_id=$1 AND id=$2 AND NOT halted RETURNING id',[tenantId,bookId]);
      if (stopped.rowCount) {
        await tx.query(`
          INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason)
          VALUES ($1,$2,$3,true,'Paper broker reconciliation requires review')
        `,[randomUUID(),bookId,actorId]);
      }
    }
    const result={
      id:requestId,checkedAt:clock().toISOString(),
      status:reasons.includes('BROKER_SNAPSHOT_UNAVAILABLE')?'unavailable':reasons.length?'drift':'matched',
      reasons,halted:internal.halted||reasons.length>0
    };
    await tx.query(`
      INSERT INTO lab_paper_broker_checks(tenant_id,book_id,id,actor_id,checks)
      VALUES ($1,$2,$3,$4,$5::jsonb)
    `,[tenantId,bookId,requestId,actorId,JSON.stringify(result)]);
    return result;
  });
}
