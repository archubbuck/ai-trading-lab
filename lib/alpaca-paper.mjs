import { createHash } from 'node:crypto';
import { createHttpClient } from '@accelerate/http/client';
import { postgresIdempotency } from '@accelerate/data/idempotency/postgres';
import { cents, dollars } from './paper-accounting.mjs';

export const PAPER_HOST = 'https://paper-api.alpaca.markets';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const clientIdPattern = /^lab-[a-f0-9]{40}$/;
const statuses = new Set([
  'new','partially_filled','filled','done_for_day','canceled','expired','replaced','pending_cancel',
  'pending_replace','accepted','pending_new','accepted_for_bidding','stopped','rejected','suspended','calculated'
]);
const closed = new Set(['filled','canceled','expired','rejected','replaced']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const preserveMs = 86400000;
const leaseMs = 30000;
export const paperClientOrderId = (bookId, orderId) => 'lab-' + hash([bookId,orderId]).slice(0,40);

export function paperOrderPayload(order, clientOrderId) {
  if (typeof order?.symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(order.symbol) ||
      !['buy','sell'].includes(order.side) || !Number.isSafeInteger(order.shares) || order.shares < 1 ||
      order.shares > 1000000 || cents(order.limitPrice) <= 0n || typeof clientOrderId!=='string' || !clientIdPattern.test(clientOrderId)) throw Error('Invalid paper order');
  return {
    symbol:order.symbol,side:order.side,qty:String(order.shares),type:'limit',time_in_force:'day',
    limit_price:order.limitPrice,extended_hours:false,client_order_id:clientOrderId
  };
}

function brokerLimit(value) {
  if (typeof value !== 'string' || !/^\d{1,9}(?:\.\d{1,2}0*)?$/.test(value)) throw Error('Invalid broker limit');
  const [whole, fraction='']=value.split('.');
  return dollars(BigInt(whole)*100n+BigInt(fraction.slice(0,2).padEnd(2,'0')));
}

function brokerOrder(body, clientId, expected) {
  if (!body || body.client_order_id !== clientId || typeof body.id!=='string' || !uuid.test(body.id) || !statuses.has(body.status) ||
      typeof body.symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(body.symbol) ||
      !['buy','sell'].includes(body.side) || body.type !== 'limit' || body.time_in_force !== 'day' ||
      body.extended_hours !== false || typeof body.qty !== 'string' || !/^[1-9]\d{0,6}$/.test(body.qty) ||
      Number(body.qty)>1000000 || typeof body.filled_qty !== 'string' || !/^\d{1,7}(?:\.\d{1,9})?$/.test(body.filled_qty) ||
      Number(body.filled_qty)>Number(body.qty)) throw Error('Invalid broker order response');
  const limitPrice=brokerLimit(body.limit_price);
  if (expected && (body.symbol!==expected.symbol || body.side!==expected.side || body.qty!==expected.qty ||
    limitPrice!==expected.limit_price)) throw Error('Paper client order ID maps to different terms');
  return {
    id:body.id,clientOrderId:clientId,symbol:body.symbol,side:body.side,quantity:body.qty,
    limitPrice,status:body.status,filledQuantity:body.filled_qty,
    ...(typeof body.submitted_at==='string'&&Number.isFinite(Date.parse(body.submitted_at))?
      {submittedAt:new Date(body.submitted_at).toISOString()}:{})
  };
}

export function paperIntentIdentity(accountId,clientId,order) {
  const payload=paperOrderPayload(order,clientId);
  return { key:'alpaca-paper:'+hash([accountId,clientId]), fingerprint:hash(payload) };
}

async function prepareSubmission(db, accountId, clientId, order) {
  const {key,fingerprint}=paperIntentIdentity(accountId,clientId,order);
  return db.transaction(async tx => {
    const record=await tx.query(`
      INSERT INTO lab_paper_broker_intents(key,fingerprint) VALUES ($1,$2)
      ON CONFLICT DO NOTHING RETURNING key
    `, [key,fingerprint]);
    const {rows}=await tx.query('SELECT fingerprint FROM lab_paper_broker_intents WHERE key=$1',[key]);
    if (rows[0]?.fingerprint!==fingerprint) throw Error('Conflicting paper order identity');
    const scoped={query:tx.query,transaction:operation=>tx.savepoint(operation)};
    const decision=await postgresIdempotency(scoped).claim({key,fingerprint},leaseMs);
    if (decision.status==='conflict') throw Error('Conflicting paper order identity');
    return {fresh:record.rowCount===1,decision};
  });
}

export class PaperAccountError extends Error {
  constructor(code,message='Paper account verification failed',broker) {
    super(message);
    this.code=code;
    this.broker=broker;
  }
}

function paperConnection({env,transport}) {
  if (env.ALPACA_TRADING_BASE_URL!==PAPER_HOST) throw new PaperAccountError('PAPER_HOST_INVALID','Paper-only broker host required');
  const key=env.ALPACA_API_KEY_ID,secret=env.ALPACA_API_SECRET_KEY;
  if (!key || !secret) throw new PaperAccountError('PAPER_CREDENTIALS_MISSING','Dedicated paper account configuration required');
  const client=transport??createHttpClient({
    baseUrl:PAPER_HOST,timeoutMs:7000,maxResponseBytes:2000000,
    fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})
  });
  return (method,url,body)=>client.send({
    method,url,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json','content-type':'application/json'},
    ...(body?{body}:{})
  });
}

async function readActivePaperAccount(send) {
  let response;
  try {
    response=await send('GET','/v2/account');
  } catch {
    throw new PaperAccountError('PAPER_BROKER_UNREACHABLE');
  }
  const {status,body,headers}=response;
  if (status===401 || status===403) {
    const requestId=headers?.['x-request-id'];
    const broker={status};
    if (typeof requestId==='string' && /^[A-Za-z0-9_-]{1,96}$/.test(requestId)) broker.requestId=requestId;
    throw new PaperAccountError('PAPER_CREDENTIALS_REJECTED',undefined,broker);
  }
  if (status!==200) throw new PaperAccountError('PAPER_BROKER_RESPONSE_ERROR');
  if (typeof body?.id!=='string' || !uuid.test(body.id)) throw new PaperAccountError('PAPER_ACCOUNT_RESPONSE_INVALID');
  if (body.status!=='ACTIVE' || body.trading_blocked!==false || body.account_blocked!==false) {
    throw new PaperAccountError('PAPER_ACCOUNT_RESTRICTED');
  }
  return body;
}

export const paperDiagnosticsEnabled=(env=process.env)=>
  env.VERCEL_ENV==='production' && env.LAB_PAPER_DIAGNOSTICS_ENABLED==='1';

export async function verifyPaperAccount({env=process.env,transport}={}) {
  if (!paperDiagnosticsEnabled(env)) throw Error('Paper diagnostics disabled');
  return paperSession({env,transport}).account();
}

export function paperPreflightAllowed(tenantId,env=process.env) {
  return paperDiagnosticsEnabled(env) && typeof tenantId==='string' && tenantId.length>0 &&
    env.LAB_PAPER_PREFLIGHT_TENANT_ID===tenantId;
}

export async function readPaperPreflight(tenantId,{env=process.env,transport}={}) {
  if (!paperPreflightAllowed(tenantId,env)) throw Error('Paper preflight disabled for tenant');
  const {account,positions,openOrderCount}=await paperSession({env,transport}).snapshot();
  const supportedCash=account.currency==='USD' && typeof account.cash==='string' &&
    /^(0|[1-9]\d{0,8})(?:\.\d{1,2}0*)?$/.test(account.cash);
  const cash=supportedCash?Number(account.cash).toFixed(2):null;
  return {
    ready:cash!==null && Number(cash)>0 && positions.length===0 && openOrderCount===0,
    cash,positionCount:positions.length,openOrderCount
  };
}

export async function resolvePaperAccountId({env=process.env,transport}={}) {
  if (!paperDiagnosticsEnabled(env)) throw Error('Paper diagnostics disabled');
  const accountNumber=env.ALPACA_PAPER_ACCOUNT_ID;
  if (!/^PA[A-Z0-9_-]{1,126}$/i.test(accountNumber??'')) throw new PaperAccountError('PAPER_ACCOUNT_NUMBER_REQUIRED','A configured paper account number is required');
  const account=await readActivePaperAccount(paperConnection({env,transport}));
  if (account.account_number!==accountNumber) throw new PaperAccountError('PAPER_ACCOUNT_MISMATCH');
  return account.id;
}

function paperSession({env,transport}) {
  const send=paperConnection({env,transport});
  const accountId=env.ALPACA_PAPER_ACCOUNT_ID;
  if (!uuid.test(accountId??'')) throw new PaperAccountError('PAPER_ACCOUNT_ID_REQUIRED','Dedicated paper account configuration required');

  async function readAccount() {
    const account=await readActivePaperAccount(send);
    if (account.id!==accountId) throw new PaperAccountError('PAPER_ACCOUNT_MISMATCH');
    return account;
  }

  async function account() {
    await readAccount();
    return {id:accountId,status:'ACTIVE'};
  }

  async function snapshot(expectedAccountId=accountId) {
    if (expectedAccountId!==accountId) throw Error('Mapped paper account differs from configured account');
    const verified=await readAccount();
    const positions=await send('GET','/v2/positions');
    const orders=await send('GET','/v2/orders?status=open&limit=100');
    if (positions.status!==200 || orders.status!==200 || !Array.isArray(positions.body) ||
        !Array.isArray(orders.body) || orders.body.length>=100 || positions.body.length>10000) throw Error('Broker reconciliation unavailable');
    return {
      account:{id:accountId,cash:verified.cash,currency:verified.currency},
      positions:positions.body.map(row=>({symbol:row?.symbol,qty:row?.qty,side:row?.side,assetClass:row?.asset_class})),
      openOrderCount:orders.body.length
    };
  }

  function assertMappedAccount(expectedAccountId) {
    if (expectedAccountId!==undefined && expectedAccountId!==accountId) throw Error('Mapped paper account differs from configured account');
  }

  async function lookupOrder(clientId,expected) {
    if (typeof clientId!=='string' || !clientIdPattern.test(clientId)) throw Error('Invalid client order ID');
    const r=await send('GET','/v2/orders:by_client_order_id?'+new URLSearchParams({client_order_id:clientId}));
    if (r.status===404) return null;
    if (r.status!==200) throw Error('Paper order lookup unavailable');
    return brokerOrder(r.body,clientId,expected);
  }

  async function lookup(clientId,expectedAccountId) {
    assertMappedAccount(expectedAccountId);
    await account();
    return lookupOrder(clientId);
  }

  async function fills(orderId,submittedAt,expectedAccountId) {
    assertMappedAccount(expectedAccountId);
    if (!uuid.test(orderId??'') || typeof submittedAt!=='string' || !Number.isFinite(Date.parse(submittedAt))) {
      throw Error('Invalid paper fill query');
    }
    await account();
    // Use one millisecond of overlap because the API after boundary is exclusive.
    const after=new Date(Date.parse(submittedAt)-1).toISOString();
    const query=new URLSearchParams({after,direction:'asc',page_size:'100'});
    const response=await send('GET','/v2/account/activities/FILL?'+query);
    if (response.status!==200 || !Array.isArray(response.body) || response.body.length>=100) throw Error('Paper fill history is incomplete or unavailable');
    return response.body.filter(row=>row?.order_id===orderId).map(row=>({
      activityType:row.activity_type,id:row.id,orderId:row.order_id,symbol:row.symbol,side:row.side,
      price:row.price,quantity:row.qty,cumulativeQuantity:row.cum_qty,transactionTime:row.transaction_time
    }));
  }

  return {send,account,snapshot,accountId,assertMappedAccount,lookup,lookupOrder,fills};
}

export function createPaperObserver({env=process.env,transport}={}) {
  if (env.VERCEL_ENV!=='production' || env.LAB_PAPER_RECONCILIATION_ENABLED!=='1') throw Error('Paper reconciliation disabled');
  const {account,snapshot,lookup,fills}=paperSession({env,transport});
  return {account,snapshot,lookup,fills};
}

export function createPaperBroker({env=process.env,transport,db}={}) {
  if (env.LAB_EXTERNAL_PAPER_ENABLED!=='1' || env.VERCEL_ENV!=='production') throw Error('External paper execution disabled');
  const {send,account,accountId,snapshot,lookup,lookupOrder,assertMappedAccount}=paperSession({env,transport});

  async function submit(order,clientId,{expectedAccountId,signal}={}) {
    assertMappedAccount(expectedAccountId);
    signal?.throwIfAborted();
    if (!db) throw Error('Persistent paper idempotency is required');
    const payload=paperOrderPayload(order,clientId);
    await account();
    const {fresh,decision}=await prepareSubmission(db,accountId,clientId,order);
    const store=postgresIdempotency(db);
    const unknown={status:'unknown',clientOrderId:clientId};
    const record=async result=>{
      const outcome={status:result.status==='rejected'?'failed':'completed',result};
      if (decision.status==='claimed') await store.finish(decision.claim,outcome,preserveMs);
      if (decision.status==='abandoned') await store.reconcile(decision.claim,outcome,preserveMs);
      return result;
    };
    if (decision.status==='failed' && decision.result?.code==='BROKER_REJECTED' &&
      decision.result.clientOrderId===clientId) return decision.result;
    const existing=await lookupOrder(clientId,payload);
    if (existing) return record({status:existing.status==='rejected'?'rejected':'observed',order:existing});
    if (!fresh || decision.status!=='claimed') return unknown;

    signal?.throwIfAborted();
    let response;
    try { response=await send('POST','/v2/orders',payload); }
    catch { return unknown; }
    if ([400,403].includes(response.status)) return record({status:'rejected',clientOrderId:clientId,code:'BROKER_REJECTED'});
    if ([200,201].includes(response.status)) {
      const saved=brokerOrder(response.body,clientId,payload);
      return record({status:saved.status==='rejected'?'rejected':'observed',order:saved});
    }
    // Duplicate-ID, transport and unclassified failures must be reconciled by lookup.
    return unknown;
  }

  async function cancel(clientId,{accountId:expectedAccount,brokerOrderId}={}) {
    assertMappedAccount(expectedAccount);
    await account();
    const before=await lookupOrder(clientId);
    if (!before || (brokerOrderId && before.id!==brokerOrderId)) return {status:'unknown',clientOrderId:clientId};
    if (closed.has(before.status)) return {status:'observed',order:before};
    if (before.status==='pending_cancel') return {status:'requested',order:before};
    let result;
    try { result=await send('DELETE','/v2/orders/'+before.id); } catch { return {status:'unknown',clientOrderId:clientId}; }
    if (result.status===204) return {status:'requested',order:before};
    const observed=await lookupOrder(clientId);
    return observed && observed.id===before.id && closed.has(observed.status) ? {status:'observed',order:observed} : {status:'unknown',clientOrderId:clientId};
  }

  return {account,lookup,submit,cancel,snapshot};
}
