import { createHash } from 'node:crypto';
import { paperClientOrderId,paperIntentIdentity } from './alpaca-paper.mjs';
import { cents,dollars } from './paper-accounting.mjs';
import { lockBook,reconcileInTransaction,recordBrokerFillInTransaction } from './paper-store.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const identifier=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const terminal=new Set(['filled','canceled','expired','rejected','replaced']);
const payloadHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export class ExternalPaperOrderError extends Error {
  constructor(code,status=409) {
    super(code);
    this.code=code;
    this.status=status;
  }
}

function validScope({tenantId,bookId,orderId}) {
  if (!tenantId || typeof bookId!=='string' || !uuid.test(bookId) ||
      typeof orderId!=='string' || !identifier.test(orderId)) throw new ExternalPaperOrderError('INVALID_ORDER_REFERENCE',400);
}

async function mappedOrder(tx,scope) {
  const {tenantId,bookId,orderId}=scope;
  const book=await lockBook(tx,tenantId,bookId);
  if (!book.halted) throw new ExternalPaperOrderError('HALT_REQUIRED');
  const {rows}=await tx.query(`
    SELECT a.account_id,o.payload,o.state,o.proposed_by,(SELECT EXISTS(
     SELECT 1 FROM lab_paper_order_events e WHERE e.book_id=o.book_id AND e.order_id=o.id AND e.action='approved' AND e.actor_id<>o.proposed_by
    )) AS independently_approved
    FROM lab_paper_broker_accounts a JOIN lab_paper_orders o ON o.book_id=a.book_id
    WHERE a.tenant_id=$1 AND a.book_id=$2 AND o.id=$3
  `,[tenantId,bookId,orderId]);
  if (!rows[0]) throw new ExternalPaperOrderError('MAPPED_ORDER_NOT_FOUND',404);
  return rows[0];
}

async function linkedOrder(tx,{tenantId,bookId,orderId}) {
  const {rows}=await tx.query(`
    SELECT client_id,broker_order_id,submitted_at FROM lab_paper_broker_orders
    WHERE tenant_id=$1 AND book_id=$2 AND order_id=$3
  `,[tenantId,bookId,orderId]);
  return rows[0];
}

function assertRemote(verified,payload,clientId,expectedId) {
  if (!verified || verified.clientOrderId!==clientId || !uuid.test(verified.id??'') ||
      (expectedId && verified.id!==expectedId) || verified.symbol!==payload.symbol ||
      verified.side!==payload.side || verified.quantity!==String(payload.shares) || verified.limitPrice!==payload.limitPrice) {
    throw new ExternalPaperOrderError('BROKER_ORDER_TERMS_MISMATCH');
  }
}

export async function linkPaperBrokerOrder(db,scope,{observer}) {
  validScope(scope);
  return db.transaction(async tx=>{
    const order=await mappedOrder(tx,scope);
    const prior=await linkedOrder(tx,scope);
    if (prior) return {linked:true};
    if (order.state!=='approved' || !order.independently_approved) throw new ExternalPaperOrderError('INDEPENDENT_APPROVAL_REQUIRED');
    const {tenantId,bookId,orderId}=scope;
    const clientId=paperClientOrderId(bookId,orderId);
    const {key,fingerprint}=paperIntentIdentity(order.account_id,clientId,order.payload);
    const saved=await tx.query('SELECT 1 FROM lab_paper_broker_intents WHERE key=$1 AND fingerprint=$2',[key,fingerprint]);
    if (!saved.rowCount) throw new ExternalPaperOrderError('BROKER_SUBMISSION_INTENT_REQUIRED');
    const verified=await observer.lookup(clientId,order.account_id);
    assertRemote(verified,order.payload,clientId);
    if (!verified.submittedAt || !Number.isFinite(Date.parse(verified.submittedAt))) throw new ExternalPaperOrderError('BROKER_SUBMISSION_TIME_REQUIRED');
    await tx.query(`
      INSERT INTO lab_paper_broker_orders(tenant_id,book_id,order_id,client_id,broker_order_id,submitted_at)
      VALUES ($1,$2,$3,$4,$5,$6)
    `,[tenantId,bookId,orderId,clientId,verified.id,verified.submittedAt]);
    return {linked:true};
  });
}

function whole(value) {
  if (typeof value!=='string' || !/^\d{1,7}(?:\.0{1,9})?$/.test(value)) throw new ExternalPaperOrderError('UNSUPPORTED_BROKER_FILL_QUANTITY');
  return Number(value.split('.')[0]);
}

function exactPrice(value) {
  if (typeof value!=='string' || !/^\d{1,9}(?:\.\d{1,2}0*)?$/.test(value)) throw new ExternalPaperOrderError('UNSUPPORTED_BROKER_FILL_PRICE');
  const [major,fraction='']=value.split('.');
  const result=BigInt(major)*100n+BigInt(fraction.slice(0,2).padEnd(2,'0'));
  if (result<=0n) throw new ExternalPaperOrderError('UNSUPPORTED_BROKER_FILL_PRICE');
  return result;
}

function normalizeFills(rows,order,link,broker,now) {
  if (!Array.isArray(rows) || rows.length>24) throw new ExternalPaperOrderError('BROKER_FILL_WINDOW_UNSUPPORTED');
  const ids=new Set();
  const fills=rows.map(row=>{
    if (row?.activityType!=='FILL' || row.orderId!==link.broker_order_id ||
        row.symbol!==order.symbol || row.side!==order.side || typeof row.id!=='string' ||
        !/^[A-Za-z0-9._:-]{1,160}$/.test(row.id) || ids.has(row.id)) throw new ExternalPaperOrderError('INVALID_BROKER_FILL_IDENTITY');
    ids.add(row.id);
    const quantity=whole(row.quantity),cumulative=whole(row.cumulativeQuantity),price=exactPrice(row.price);
    const time=typeof row.transactionTime==='string'?Date.parse(row.transactionTime):NaN;
    const limit=cents(order.limitPrice);
    if (quantity<1 || !Number.isFinite(time) || time<Date.parse(link.submitted_at) || time>now.getTime() ||
      (order.side==='buy' ? price>limit : price<limit)) throw new ExternalPaperOrderError('BROKER_FILL_OUTSIDE_ORDER_TERMS');
    return {activityId:row.id,sourceTime:row.transactionTime,quantity,cumulative,price:dollars(price),time};
  }).sort((a,b)=>a.cumulative-b.cumulative);
  let total=0,previous=0;
  for (const fill of fills) {
    total+=fill.quantity;
    if (fill.cumulative!==total || total>order.shares || fill.time<previous) throw new ExternalPaperOrderError('BROKER_FILL_COVERAGE_MISMATCH');
    previous=fill.time;
  }
  if (total!==whole(broker.filledQuantity) || (broker.status==='filled' && total!==order.shares)) {
    throw new ExternalPaperOrderError('BROKER_FILL_COVERAGE_MISMATCH');
  }
  return fills;
}

export async function syncPaperBrokerFills(db,scope,{observer,clock=()=>new Date()}) {
  validScope(scope);
  return db.transaction(async tx=>{
    const order=await mappedOrder(tx,scope);
    const link=await linkedOrder(tx,scope);
    if (!link) throw new ExternalPaperOrderError('BROKER_ORDER_NOT_LINKED');
    const {tenantId,bookId,orderId}=scope;
    const broker=await observer.lookup(link.client_id,order.account_id);
    assertRemote(broker,order.payload,link.client_id,link.broker_order_id);
    const activities=await observer.fills(link.broker_order_id,new Date(link.submitted_at).toISOString(),order.account_id);
    const fills=normalizeFills(activities,order.payload,link,broker,clock());
    const prior=await tx.query('SELECT activity_id,fingerprint FROM lab_paper_broker_fills WHERE book_id=$1 AND order_id=$2',[bookId,orderId]);
    const receipts=new Map(prior.rows.map(row=>[row.activity_id,row.fingerprint]));
    if (receipts.size>fills.length) throw new ExternalPaperOrderError('BROKER_FILL_HISTORY_REGRESSED');
    let posted=0;
    let newActivity=false;
    for (const fill of fills) {
      const fingerprint=payloadHash([link.broker_order_id,order.payload.symbol,order.payload.side,fill]);
      const stored=receipts.get(fill.activityId);
      if (stored) {
        if (stored!==fingerprint || newActivity) throw new ExternalPaperOrderError('BROKER_FILL_HISTORY_CHANGED');
        receipts.delete(fill.activityId);
        continue;
      }
      newActivity=true;
      if (receipts.size) throw new ExternalPaperOrderError('BROKER_FILL_HISTORY_REGRESSED');
      const id='broker:'+payloadHash([link.broker_order_id,fill.activityId]);
      const payload={id,symbol:order.payload.symbol,side:order.payload.side,shares:fill.quantity,
        price:fill.price,fee:'0.00',effectiveAt:new Date(fill.time).toISOString()};
      await recordBrokerFillInTransaction(db,tx,{tenantId,bookId,fill:payload});
      await tx.query(`
        INSERT INTO lab_paper_broker_fills(book_id,order_id,activity_id,fill_id,fingerprint)
        VALUES ($1,$2,$3,$4,$5)
      `,[bookId,orderId,fill.activityId,id,fingerprint]);
      posted++;
    }
    if (!(await reconcileInTransaction(tx,{tenantId,bookId})).matched) throw new ExternalPaperOrderError('LOCAL_LEDGER_MISMATCH');
    return {status:broker.status,posted,filledQuantity:broker.filledQuantity};
  });
}

export async function cancelLinkedPaperOrder(db,scope,{broker}) {
  validScope(scope);
  const {bookId,orderId}=scope;
  const preflight=await db.transaction(async tx=>{
    const order=await mappedOrder(tx,scope);
    const link=await linkedOrder(tx,scope);
    if (!link) throw new ExternalPaperOrderError('BROKER_ORDER_NOT_LINKED');
    const fresh=await tx.query(`
      INSERT INTO lab_paper_broker_cancels(book_id,order_id,state) VALUES ($1,$2,'pending')
      ON CONFLICT DO NOTHING RETURNING state
    `,[bookId,orderId]);
    const {rows}=await tx.query('SELECT state,broker_status FROM lab_paper_broker_cancels WHERE book_id=$1 AND order_id=$2',[bookId,orderId]);
    return {order,link,prior:rows[0],fresh:fresh.rowCount===1};
  });
  const {order,link,prior,fresh}=preflight;
  if (prior.state==='terminal') return {status:prior.state,brokerStatus:prior.broker_status};

  let observation;
  try {
    observation=fresh ? await broker.cancel(link.client_id,{accountId:order.account_id,brokerOrderId:link.broker_order_id})
      : {status:'observed',order:await broker.lookup(link.client_id,order.account_id)};
  } catch { observation={status:'unknown'}; }
  const verified=observation.order?.id===link.broker_order_id?observation.order:null;
  const state=terminal.has(verified?.status)?'terminal':
    (observation.status==='requested' || verified?.status==='pending_cancel')?'requested':'unknown';
  await db.query(`
    UPDATE lab_paper_broker_cancels SET state=$3,broker_status=$4,updated_at=clock_timestamp()
    WHERE book_id=$1 AND order_id=$2 AND state<>'terminal' AND (state<>'requested' OR $3<>'unknown')
  `,[bookId,orderId,state,verified?.status??null]);
  const {rows}=await db.query('SELECT state,broker_status FROM lab_paper_broker_cancels WHERE book_id=$1 AND order_id=$2',[bookId,orderId]);
  return {status:rows[0].state,brokerStatus:rows[0].broker_status};
}
