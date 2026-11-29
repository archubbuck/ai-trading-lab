import { createHash,randomUUID } from 'node:crypto';
import { DurableWorkflowRunner } from '@accelerate/messaging/workflows';
import { createPostgresWorkflowStore } from '@accelerate/messaging/workflows/postgres';
import { createPaperBroker,createPaperObserver,paperClientOrderId,paperIntentIdentity,PAPER_HOST } from './alpaca-paper.mjs';
import { compareBrokerSnapshot } from './paper-broker-reconciliation.mjs';
import { cents } from './paper-accounting.mjs';
import { evaluateBookOrder } from './paper-orders.mjs';
import { lockBook,reconcileInTransaction } from './paper-store.mjs';
import { loadPaperQuotes } from './paper-valuation.mjs';
import { linkPaperBrokerOrder,syncPaperBrokerFills,cancelLinkedPaperOrder } from './paper-external-orders.mjs';

export const paperDispatchEnabled=(env=process.env)=>env.VERCEL_ENV==='production' &&
  env.LAB_EXTERNAL_PAPER_ENABLED==='1' && env.LAB_PAPER_RECONCILIATION_ENABLED==='1' &&
  env.ALPACA_TRADING_BASE_URL===PAPER_HOST && bookIdPattern.test(env.ALPACA_PAPER_ACCOUNT_ID??'') &&
  Boolean(env.ALPACA_PAPER_API_KEY_ID&&env.ALPACA_PAPER_API_SECRET_KEY);

export const dispatchDefinition={
  name:'paper-broker-dispatch',version:1,concurrency:1,stages:[
    {id:'submit',kind:'task',handler:'paper-submit-v1',attempts:3,timeoutMs:52000,retryMs:15000},
    {id:'poll',kind:'task',handler:'paper-poll-v1',attempts:120,timeoutMs:52000,retryMs:60000,
     when:{field:'poll',equals:true}}
  ]
};
const terminal=new Set(['filled','canceled','expired','rejected','replaced']);
const orderIdPattern=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const bookIdPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const atomic=tx=>({query:tx.query,transaction:operation=>operation(tx)});

export class PaperDispatchError extends Error {
  constructor(code,status=409){super(code);this.code=code;this.status=status;}
}

function validateScope({bookId,orderId,tenantId,actorId}) {
  if (typeof bookId!=='string' || !bookIdPattern.test(bookId) || !tenantId || !actorId ||
      (orderId!==undefined&&(typeof orderId!=='string'||!orderIdPattern.test(orderId)))) throw new PaperDispatchError('INVALID_PAPER_ORDER_REFERENCE',400);
}

async function requireMapped(tx,scope) {
  const {tenantId,bookId}=scope;
  const book=await lockBook(tx,tenantId,bookId);
  const {rows}=await tx.query('SELECT account_id FROM lab_paper_broker_accounts WHERE tenant_id=$1 AND book_id=$2',[tenantId,bookId]);
  if (!rows.length) throw new PaperDispatchError('PAPER_ACCOUNT_NOT_MAPPED');
  return {book,accountId:rows[0].account_id};
}

async function approvedOrder(tx,{bookId,orderId}) {
  const {rows}=await tx.query(`
    SELECT payload,state,EXISTS(SELECT 1 FROM lab_paper_order_events e
      WHERE e.book_id=o.book_id AND e.order_id=o.id AND e.action='approved' AND e.actor_id<>o.proposed_by) AS approved
    FROM lab_paper_orders o WHERE book_id=$1 AND id=$2
  `,[bookId,orderId]);
  if (rows[0]?.state!=='approved' || !rows[0].approved) throw new PaperDispatchError('INDEPENDENT_APPROVAL_REQUIRED');
  if(rows[0].payload.signalEvidence)throw new PaperDispatchError('SIGNAL_INTERNAL_ONLY');
  return rows[0].payload;
}

async function halt(tx,scope,reason) {
  const result=await tx.query('UPDATE lab_paper_books SET halted=true WHERE tenant_id=$1 AND id=$2 AND NOT halted',[scope.tenantId,scope.bookId]);
  if (result.rowCount) await tx.query('INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,$3,true,$4)',
    [randomUUID(),scope.bookId,scope.actorId,reason]);
}

async function reconcileExact(tx,scope,accountId,observer) {
  const local=await reconcileInTransaction(tx,scope);
  if (!local.matched) return {matched:false,reason:'LOCAL_LEDGER_MISMATCH'};
  try {
    const issues=compareBrokerSnapshot(local,await observer.snapshot(accountId),accountId);
    return {matched:issues.length===0,reason:issues[0],local};
  } catch {
    return {matched:false,reason:'BROKER_SNAPSHOT_UNAVAILABLE'};
  }
}

export async function armPaperDispatch(db,scope,{observer}) {
  validateScope(scope);
  return db.transaction(async tx=>{
    const {book,accountId}=await requireMapped(tx,scope);
    const open=await tx.query('SELECT 1 FROM lab_paper_dispatches WHERE book_id=$1 AND finished_at IS NULL',[scope.bookId]);
    if (open.rowCount) throw new PaperDispatchError('PAPER_ORDER_ALREADY_ACTIVE');
    const check=await reconcileExact(tx,scope,accountId,observer);
    if (!check.matched) {
      await halt(tx,scope,check.reason);
      return {armed:false,reason:check.reason};
    }
    if (book.halted) {
      await tx.query('UPDATE lab_paper_books SET halted=false WHERE tenant_id=$1 AND id=$2',[scope.tenantId,scope.bookId]);
      await tx.query('INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason) VALUES($1,$2,$3,false,$4)',
        [randomUUID(),scope.bookId,scope.actorId,'Paper dispatch armed after exact broker reconciliation']);
    }
    return {armed:true};
  });
}

function runner(db,deps={}) {
  return new DurableWorkflowRunner(createPostgresWorkflowStore(db),[dispatchDefinition],paperDispatchHandlers(db,deps));
}

async function dispatchOwner(db,id) {
  const {rows}=await db.query(`
    SELECT d.tenant_id AS "tenantId",d.book_id AS "bookId",d.order_id AS "orderId",a.identity_id AS "actorId"
    FROM lab_paper_dispatches d JOIN lab_workflow_access a ON a.workflow_id=d.workflow_id AND a.tenant_id=d.tenant_id
    WHERE d.workflow_id=$1
  `,[id]);
  if (!rows.length) throw Error('Missing dispatch owner');
  return rows[0];
}

async function finish(tx,scope) {
  await tx.query('UPDATE lab_paper_dispatches SET finished_at=clock_timestamp() WHERE book_id=$1 AND order_id=$2 AND finished_at IS NULL',
    [scope.bookId,scope.orderId]);
}

export async function queuePaperDispatch(db,scope) {
  validateScope(scope);
  if (!scope.orderId) throw new PaperDispatchError('INVALID_PAPER_ORDER_REFERENCE',400);
  const id='paper-'+createHash('sha256').update(JSON.stringify([scope.tenantId,scope.bookId,scope.orderId])).digest('hex');
  return db.transaction(async tx=>{
    const {book}=await requireMapped(tx,scope);
    const prior=await tx.query('SELECT workflow_id FROM lab_paper_dispatches WHERE book_id=$1 AND order_id=$2',[scope.bookId,scope.orderId]);
    if (prior.rowCount) return {id:prior.rows[0].workflow_id};
    if (book.halted) throw new PaperDispatchError('HALTED');
    await approvedOrder(tx,scope);
    if ((await tx.query('SELECT 1 FROM lab_paper_dispatches WHERE book_id=$1 AND finished_at IS NULL',[scope.bookId])).rowCount) {
      throw new PaperDispatchError('PAPER_ORDER_ALREADY_ACTIVE');
    }
    await runner(atomic(tx)).start(id,dispatchDefinition.name,dispatchDefinition.version,{});
    await tx.query('INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3)',[id,scope.tenantId,scope.actorId]);
    await tx.query('INSERT INTO lab_paper_dispatches(tenant_id,book_id,order_id,workflow_id) VALUES($1,$2,$3,$4)',
      [scope.tenantId,scope.bookId,scope.orderId,id]);
    return {id};
  });
}

export function paperDispatchHandlers(db,{broker,observer,quotes=loadPaperQuotes,clock=()=>new Date()}={}) {
  return {
    async 'paper-submit-v1'(_input,ctx) {
      const scope=await dispatchOwner(db,ctx.instanceId);
      return db.transaction(async tx=>{
        const {book,accountId}=await requireMapped(tx,scope);
        const order=await approvedOrder(tx,scope);
        const clientId=paperClientOrderId(scope.bookId,scope.orderId);
        const intent=paperIntentIdentity(accountId,clientId,order);
        const previous=await tx.query('SELECT fingerprint FROM lab_paper_broker_intents WHERE key=$1',[intent.key]);
        if (previous.rowCount) {
          await halt(tx,scope,'Paper submission recovery requires broker observation');
          if (previous.rows[0].fingerprint!==intent.fingerprint) return {poll:false,status:'blocked',reason:'BROKER_INTENT_CONFLICT'};
          const rejection=await tx.query(`
            SELECT 1 FROM accelerate_idempotency WHERE key=$1 AND fingerprint=$2 AND status='failed'
              AND result->>'code'='BROKER_REJECTED' AND result->>'clientOrderId'=$3
          `,[intent.key,intent.fingerprint,clientId]);
          if (rejection.rowCount) {
            await finish(tx,scope);
            return {poll:false,status:'rejected'};
          }
          return {poll:true,status:'recovering'};
        }
        const stop=async reason=>{
          await halt(tx,scope,reason);
          await finish(tx,scope);
          return {poll:false,status:'blocked',reason};
        };
        if (book.halted) return stop('HALTED');
        const check=await reconcileExact(tx,scope,accountId,observer);
        if (!check.matched) return stop(check.reason);
        const symbols=[...new Set([order.symbol,...check.local.positions.filter(p=>BigInt(p.shares)>0n).map(p=>p.symbol)])];
        let marketQuotes;
        try { marketQuotes=await quotes(db,symbols,ctx.signal,clock()); }
        catch { return stop('STALE_QUOTE'); }
        const now=clock();
        const risk=await evaluateBookOrder(tx,book,{...scope,order,quotes:marketQuotes,now,approved:true});
        if (!risk.allowed) return stop(risk.reason);
        const quote=marketQuotes[order.symbol];
        if (!quote || (order.side==='buy' ? cents(quote.ask)>cents(order.limitPrice) : cents(quote.bid)<cents(order.limitPrice))) {
          return stop('LIMIT_OUTSIDE_EXECUTABLE_QUOTE');
        }
        ctx.signal.throwIfAborted();
        await halt(tx,scope,'Paper broker order requires settlement before another dispatch');
        const result=await broker.submit(order,clientId,{expectedAccountId:accountId,signal:ctx.signal});
        if (result.status==='rejected' && !result.order) {
          await finish(tx,scope);
          return {poll:false,status:'rejected'};
        }
        return {poll:true,status:result.status};
      });
    },
    async 'paper-poll-v1'(_input,ctx) {
      const scope=await dispatchOwner(db,ctx.instanceId);
      const found=await db.transaction(async tx=>{
        const {accountId}=await requireMapped(tx,scope);
        await halt(tx,scope,'Awaiting verified paper settlement');
        return {accountId};
      });
      const clientId=paperClientOrderId(scope.bookId,scope.orderId);
      const observed=await observer.lookup(clientId,found.accountId);
      if (!observed) throw new PaperDispatchError('BROKER_ORDER_NOT_OBSERVED');
      ctx.signal.throwIfAborted();
      const options={observer:{...observer,lookup:async()=>observed},clock};
      await linkPaperBrokerOrder(db,scope,options);
      await syncPaperBrokerFills(db,scope,options);
      if (!terminal.has(observed.status)) throw new PaperDispatchError('BROKER_ORDER_STILL_OPEN');
      return db.transaction(async tx=>{
        const {accountId}=await requireMapped(tx,scope);
        const check=await reconcileExact(tx,scope,accountId,observer);
        if (!check.matched) return {status:'reconciliation-required',reason:check.reason};
        await finish(tx,scope);
        return {status:observed.status};
      });
    }
  };
}

export async function readPaperDispatch(db,{tenantId,bookId,orderId}) {
  const {rows}=await db.query(`
    SELECT d.workflow_id AS id,d.finished_at IS NOT NULL AS settled,w.state->>'status' AS status,
      w.state->'steps'->'/submit'->'output' AS submission,w.state->'output' AS result
    FROM lab_paper_dispatches d JOIN accelerate_workflows w ON w.id=d.workflow_id
    WHERE d.tenant_id=$1 AND d.book_id=$2 AND d.order_id=$3
  `,[tenantId,bookId,orderId]);
  return rows[0]??null;
}

export function paperDispatchDependencies(db) {
  if (!paperDispatchEnabled()) throw new PaperDispatchError('EXTERNAL_PAPER_EXECUTION_DISABLED',503);
  return {broker:createPaperBroker({db}),observer:createPaperObserver()};
}

async function advanceOnce(worker,id) {
  const advanced=await worker.tick(id);
  if (advanced) {
    const state=await worker.inspect(id);
    if (state?.status==='running' && (state.steps['/poll'].phase==='done' ||
        (state.steps['/submit'].phase==='done' && state.steps['/submit'].output?.poll===false))) {
      await worker.tick(id);
    }
  }
  return advanced;
}

export async function advancePaperDispatch(db,scope,options) {
  validateScope(scope);
  const row=await readPaperDispatch(db,scope);
  if (!row) throw new PaperDispatchError('DISPATCH_NOT_FOUND',404);
  await advanceOnce(runner(db,options??paperDispatchDependencies(db)),row.id);
  return readPaperDispatch(db,scope);
}

export async function cancelPaperDispatch(db,scope,options) {
  validateScope(scope);
  const row=await readPaperDispatch(db,scope);
  if (!row || row.settled) throw new PaperDispatchError('ACTIVE_DISPATCH_NOT_FOUND',404);
  return cancelLinkedPaperOrder(db,scope,options??paperDispatchDependencies(db));
}

export async function pollActivePaperDispatch(db) {
  if (!paperDispatchEnabled()) return false;
  const {rows}=await db.query(`
    SELECT d.workflow_id FROM lab_paper_dispatches d JOIN accelerate_workflows w ON w.id=d.workflow_id
    WHERE d.finished_at IS NULL AND w.state->>'status'='running' AND w.state->'steps'->'/submit'->>'phase'='done'
      AND w.state->'steps'->'/submit'->'output'->>'poll'='true'
    ORDER BY COALESCE((SELECT max(cursor) FROM accelerate_workflow_history h WHERE h.instance_id=w.id),0),d.workflow_id LIMIT 1
  `);
  if (!rows.length) return false;
  return advanceOnce(runner(db,paperDispatchDependencies(db)),rows[0].workflow_id);
}
