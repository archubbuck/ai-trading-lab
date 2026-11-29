import { DurableWorkflowRunner } from '@accelerate/messaging/workflows';
import { createPostgresWorkflowStore } from '@accelerate/messaging/workflows/postgres';
import { singleAssetSpecs } from './strategy-specs.mjs';
import { digest } from './datasets.mjs';
import { alpacaHistory } from './alpaca.mjs';
import { alignBars } from './market-data.mjs';
import { evaluateCatalog } from './catalog-evaluation.mjs';
import { saveBatch } from './batch-store.mjs';
import { signal as strategySignal } from './engine.mjs';
import { money } from './sdk.mjs';

const dayMs=86400000;
const symbolPattern=/^[A-Z][A-Z0-9.-]{0,9}$/;
const isoDay=time=>new Date(time).toISOString().slice(0,10);
const atomic=tx=>({query:tx.query,transaction:operation=>operation(tx)});
export const evaluationCronEnabled=(env=process.env)=>env.VERCEL_ENV==='production'&&env.LAB_SCHEDULED_EVALUATIONS_ENABLED==='1';

export const scheduledEvaluationDefinition={
  name:'scheduled-strategy-evaluation',version:1,concurrency:1,stages:[
    {id:'snapshot',kind:'task',handler:'evaluation-snapshot-v1',attempts:3,timeoutMs:40000,retryMs:60000},
    {id:'evaluate',kind:'task',handler:'evaluate-approved-v1',attempts:2,timeoutMs:15000,retryMs:15000,
     when:{field:'status',equals:'ready'}}
  ]
};

export class ScheduledEvaluationError extends Error {
  constructor(code,status=409) {super(code);this.code=code;this.status=status;}
}

export async function approvedScheduledStrategy(db,tenantId,{strategy,version,strategyHash},lock=false) {
  const canonical=singleAssetSpecs.find(spec=>spec.id===strategy&&spec.id!=='benchmark'&&spec.version===version);
  if (!canonical) return false;
  const {rows}=await db.query(`
    SELECT v.sha256,v.spec FROM lab_strategy_review r JOIN lab_strategy_versions v ON v.id=r.strategy_id AND v.version=r.version
    WHERE r.tenant_id=$1 AND r.strategy_id=$2 AND r.version=$3 AND r.state='approved' ${lock?'FOR SHARE OF r':''}
  `,[tenantId,strategy,version]);
  if (!rows.length) return false;
  const expected=await digest(canonical);
  return (!strategyHash || strategyHash===expected) && rows[0].sha256===expected && await digest(rows[0].spec)===expected;
}

async function setting(db,tenantId) {
  const {rows}=await db.query('SELECT symbol,benchmark,strategy,version,enabled,identity_id AS "identityId" FROM lab_scheduled_evaluations WHERE tenant_id=$1',[tenantId]);
  return rows[0]??null;
}

export async function saveScheduledEvaluation(db,subject,input) {
  const {symbol,benchmark,strategy,version,enabled}=input??{};
  if (![symbol,benchmark].every(s=>typeof s==='string'&&symbolPattern.test(s)) || symbol===benchmark ||
      typeof strategy!=='string' || typeof version!=='string' || typeof enabled!=='boolean') {
    throw new ScheduledEvaluationError('INVALID_EVALUATION_SETTING',400);
  }
  await db.transaction(async tx=>{
    if (!await approvedScheduledStrategy(tx,subject.tenantId,{strategy,version},true)) {
      // A retired version may always be paused, but it cannot be used for a new configuration.
      const previous=await setting(tx,subject.tenantId);
      if (enabled || !previous || previous.strategy!==strategy || previous.version!==version ||
          previous.symbol!==symbol || previous.benchmark!==benchmark) throw new ScheduledEvaluationError('APPROVED_STRATEGY_REQUIRED');
    }
    await tx.query(`
      INSERT INTO lab_scheduled_evaluations(tenant_id,identity_id,symbol,benchmark,strategy,version,enabled)
      VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(tenant_id) DO UPDATE SET identity_id=EXCLUDED.identity_id,symbol=EXCLUDED.symbol,
        benchmark=EXCLUDED.benchmark,strategy=EXCLUDED.strategy,version=EXCLUDED.version,enabled=EXCLUDED.enabled
    `,[subject.tenantId,subject.id,symbol,benchmark,strategy,version,enabled]);
  });
}

async function completedMarketSession(db,{symbol,benchmark},now) {
  const today=Date.parse(isoDay(now.getTime()));
  const yesterday=isoDay(today-dayMs);
  const {rows}=await db.query(`
    WITH session AS (SELECT max(session_date) AS day FROM lab_market_sessions WHERE close_at<=$3 AND session_date<=$2)
    SELECT session.day::text AS day FROM session WHERE session.day >= $2::date-6
      AND NOT EXISTS(SELECT 1 FROM generate_series(session.day,$2::date,'1 day'::interval) d
        WHERE NOT EXISTS(SELECT 1 FROM lab_market_calendar_ranges r WHERE d::date BETWEEN r.start_date AND r.end_date))
      AND (SELECT count(*) FROM lab_market_watch w WHERE w.enabled AND w.symbol=ANY($1::text[])
        AND w.last_session>=session.day
        AND EXISTS(SELECT 1 FROM lab_daily_bars b WHERE b.symbol=w.symbol AND b.feed='iex'
          AND b.adjustment='split' AND b.session_date=session.day))=2
  `,[[symbol,benchmark],yesterday,now]);
  const day=rows[0]?.day;
  if (!day || today-Date.parse(day)>7*dayMs) throw new ScheduledEvaluationError('MARKET_SESSION_NOT_SYNCHRONIZED');
  return day;
}

function runner(db,options) {
  return new DurableWorkflowRunner(createPostgresWorkflowStore(db),[scheduledEvaluationDefinition],scheduledEvaluationHandlers(db,options));
}

export async function queueScheduledEvaluation(db,subject,{origin='manual',now=new Date()}={}) {
  return db.transaction(async tx=>{
    const current=await setting(tx,subject.tenantId);
    if (!current || (origin==='scheduled'&&!current.enabled)) throw new ScheduledEvaluationError('EVALUATION_SCHEDULE_DISABLED');
    const identity=origin==='scheduled'?current.identityId:subject.id;
    if (!(await tx.query('SELECT 1 FROM lab_memberships WHERE tenant_id=$1 AND identity_id=$2 AND active',[subject.tenantId,identity])).rowCount) {
      throw new ScheduledEvaluationError('ACTIVE_MEMBERSHIP_REQUIRED',403);
    }
    if (!await approvedScheduledStrategy(tx,subject.tenantId,current,true)) throw new ScheduledEvaluationError('APPROVED_STRATEGY_REQUIRED');
    const end=await completedMarketSession(tx,current,now);
    const start=isoDay(Date.parse(end)-3*365*dayMs);
    const canonical=singleAssetSpecs.find(spec=>spec.id===current.strategy&&spec.version===current.version);
    const plan={symbol:current.symbol,benchmark:current.benchmark,strategy:current.strategy,version:current.version,strategyHash:await digest(canonical),start,end};
    const id='evaluation-'+await digest([subject.tenantId,plan]);
    const existing=await tx.query('SELECT 1 FROM lab_workflow_access WHERE workflow_id=$1 AND tenant_id=$2',[id,subject.tenantId]);
    if (existing.rowCount) return {id,queued:false};
    // Origin is not part of the identity: a manual and scheduled run share the same session evidence.
    await runner(atomic(tx)).start(id,scheduledEvaluationDefinition.name,scheduledEvaluationDefinition.version,plan);
    const access=await tx.query('INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING workflow_id',[id,subject.tenantId,identity]);
    return {id,queued:access.rowCount===1};
  });
}

async function tenantFor(db,id) {
  const {rows}=await db.query('SELECT tenant_id FROM lab_workflow_access WHERE workflow_id=$1',[id]);
  if (!rows[0]) throw Error('Missing evaluation owner');
  return rows[0].tenant_id;
}

function verifyDataset(data,plan) {
  if (data?.symbol!==plan.symbol || data.benchmarkSymbol!==plan.benchmark || data.source!=='Alpaca' ||
      data.feed!=='iex' || data.adjustment!=='split' || data.requestedStart!==plan.start || data.requestedEnd!==plan.end ||
      data.bars?.at(-1)?.date!==plan.end || data.bars.some(bar=>bar.date<plan.start||bar.date>plan.end)) {
    throw new ScheduledEvaluationError('DATASET_CUTOFF_OR_PROVENANCE_MISMATCH');
  }
  alignBars(data.bars,data.benchmark);
}

export function scheduledEvaluationHandlers(db,{load=alpacaHistory,accounting=money}={}) {
  return {
    async 'evaluation-snapshot-v1'(plan,ctx) {
      const tenantId=await tenantFor(db,ctx.instanceId);
      if (!await approvedScheduledStrategy(db,tenantId,plan)) return {status:'blocked',reason:'STRATEGY_APPROVAL_CHANGED'};
      const data=await load({symbol:plan.symbol,benchmarkSymbol:plan.benchmark,start:plan.start,end:plan.end},ctx.signal);
      verifyDataset(data,plan);
      if (!/^[a-f0-9]{64}$/.test(data.datasetId??'')) throw Error('Persisted dataset required');
      return {status:'ready',datasetId:data.datasetId,plan};
    },
    async 'evaluate-approved-v1'({datasetId,plan},ctx) {
      const tenantId=await tenantFor(db,ctx.instanceId);
      if (!await approvedScheduledStrategy(db,tenantId,plan)) return {status:'blocked',reason:'STRATEGY_APPROVAL_CHANGED'};
      const {rows}=await db.query('SELECT payload FROM lab_datasets WHERE id=$1',[datasetId]);
      const data=rows[0]?.payload;
      if (!data || await digest(data)!==datasetId) throw Error('Pinned evaluation input failed integrity verification');
      verifyDataset(data,plan);
      const evidence=evaluateCatalog({
        symbol:plan.symbol,bars:data.bars,benchmark:data.benchmark,strategyIds:[plan.strategy]
      },accounting,ctx.signal);
      const result={...evidence,datasetId,source:data.source,feed:data.feed,adjustment:data.adjustment,benchmarkSymbol:plan.benchmark,
        scheduledEvaluation:{session:plan.end,strategyHash:plan.strategyHash,
          signal:{version:1,symbol:plan.symbol,strategy:plan.strategy,strategyVersion:plan.version,
            flat:strategySignal(plan.strategy,data.bars,data.benchmark,false,0),
            holding:strategySignal(plan.strategy,data.bars,data.benchmark,true,0)}}};
      return db.transaction(async tx=>{
        if (!await approvedScheduledStrategy(tx,tenantId,plan,true)) return {status:'blocked',reason:'STRATEGY_APPROVAL_CHANGED'};
        ctx.signal.throwIfAborted();
        const id=await saveBatch(atomic(tx),result,tenantId);
        return {status:'complete',id,datasetId};
      });
    }
  };
}

export async function advanceScheduledEvaluation(db,subject,id,options) {
  if (typeof id!=='string'||!/^evaluation-[a-f0-9]{64}$/.test(id)) throw new ScheduledEvaluationError('INVALID_EVALUATION_ID',400);
  const owned=await db.query('SELECT 1 FROM lab_workflow_access WHERE workflow_id=$1 AND tenant_id=$2',[id,subject.tenantId]);
  if (!owned.rowCount) throw new ScheduledEvaluationError('EVALUATION_NOT_FOUND',404);
  const worker=runner(db,options);
  // Two bounded stages. For a long snapshot, the next request continues the job.
  await worker.tick(id);
  const state=await worker.inspect(id);
  if (state?.steps['/evaluate']?.phase==='done' || state?.steps['/snapshot']?.output?.status==='blocked') await worker.tick(id);
}

export async function inspectScheduledEvaluations(db,subject) {
  const [config,history]=await Promise.all([
    setting(db,subject.tenantId),
    db.query(`
      SELECT w.id,w.state->>'status' AS status,w.state->'input'->>'end' AS session,
        w.state->'input'->>'symbol' AS symbol,w.state->'input'->>'strategy' AS strategy,
        w.state->'output' AS result
      FROM lab_workflow_access a JOIN accelerate_workflows w ON w.id=a.workflow_id
      WHERE a.tenant_id=$1 AND w.state->'plan'->>'name'=$2
      ORDER BY w.state->'input'->>'end' DESC,w.id LIMIT 20
    `,[subject.tenantId,scheduledEvaluationDefinition.name])
  ]);
  const {identityId,...safe}=config??{};
  return {settings:config?safe:null,automatic:evaluationCronEnabled()&&process.env.LAB_RESEARCH_CRON_ENABLED==='1',runs:history.rows};
}

export async function dispatchScheduledEvaluations(db,now=new Date()) {
  const {rows}=await db.query(`
    SELECT e.tenant_id AS "tenantId" FROM lab_scheduled_evaluations e JOIN lab_memberships m
      ON m.tenant_id=e.tenant_id AND m.identity_id=e.identity_id AND m.active
    WHERE e.enabled
    ORDER BY e.last_attempt NULLS FIRST,e.tenant_id LIMIT 4
  `);
  const outcomes=await Promise.allSettled(rows.map(async subject=>{
    try { return await queueScheduledEvaluation(db,subject,{origin:'scheduled',now}); }
    finally { await db.query('UPDATE lab_scheduled_evaluations SET last_attempt=$2 WHERE tenant_id=$1',[subject.tenantId,now]); }
  }));
  return {
    queued:outcomes.filter(item=>item.status==='fulfilled'&&item.value.queued).length,
    waiting:outcomes.filter(item=>item.status==='rejected'&&item.reason instanceof ScheduledEvaluationError).length,
    errors:outcomes.filter(item=>item.status==='rejected'&&!(item.reason instanceof ScheduledEvaluationError)).length
  };
}
