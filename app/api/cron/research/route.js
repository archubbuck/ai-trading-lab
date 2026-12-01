import {syncMarket} from '../../../../lib/market-sync.mjs';
import {closeValuationCronEnabled,tickCloseValuations} from '../../../../lib/paper-close-valuations.mjs';
import {evaluationCronEnabled,dispatchScheduledEvaluations,scheduledEvaluationDefinition} from '../../../../lib/scheduled-evaluations.mjs';
import {pollActivePaperDispatch} from '../../../../lib/paper-dispatch.mjs';
import {tickDailyReports} from '../../../../lib/daily-reports.mjs';
import {operationalFlags,audited,operationalLogger} from '../../../../lib/operations.mjs';
import {timingSafeEqual} from 'node:crypto';
import {runtimeDb} from '../../../../lib/db.mjs';
import {draftDefinition,draftReviewPath} from '../../../../lib/draft-workflows.mjs';
import {discoveryScheduler,discoveryDefinition,discoveryCronEnabled} from '../../../../lib/research-discovery.mjs';
import {researchAiConfig} from '../../../../lib/research-ai.mjs';
import {researchRunner,researchWorkflowNames,advanceResearchJob} from '../../../../lib/research-workflows.mjs';
export const runtime='nodejs';
const logger=operationalLogger();
export const maxDuration=60;
export const dynamic='force-dynamic';
function allowed(req){const secret=process.env.CRON_SECRET;if(!secret)return false;const a=Buffer.from(req.headers.get('authorization')??''),b=Buffer.from('Bearer '+secret);return a.length===b.length&&timingSafeEqual(a,b)}
export async function GET(req){
 if(!allowed(req))return Response.json({error:'Forbidden'},{status:403});
 if(!operationalFlags().researchCron)return Response.json({enabled:false});
 return audited('research.tick',{id:'research-cron'},async()=>{try{
  const db=runtimeDb();if(!db)throw Error('Database required');
  const discovery=discoveryCronEnabled();
  const dispatched=discovery?await discoveryScheduler(db).tick():false;
  // Publish close-time signals in the same nightly invocation that queues them.
  const evaluations=evaluationCronEnabled()
   ? await dispatchScheduledEvaluations(db).catch(()=>({queued:0,waiting:0,errors:1}))
   : null;
  const workflowNames=[...researchWorkflowNames,discoveryDefinition.name,scheduledEvaluationDefinition.name];
  if(researchAiConfig())workflowNames.push(draftDefinition.name);
  const jobs=(await db.query(`
   SELECT id FROM accelerate_workflows
   WHERE EXISTS (SELECT 1 FROM lab_workflow_access a WHERE a.workflow_id=accelerate_workflows.id)
    AND state->'plan'->>'name'=ANY($1::text[])
    AND state->'steps'->($2::text)->>'phase' IS DISTINCT FROM 'approval'
    AND state->>'status' IN ('running','unwinding')
   ORDER BY (state->'plan'->>'name'=$3) DESC,
    COALESCE((SELECT max(cursor) FROM accelerate_workflow_history h WHERE h.instance_id=accelerate_workflows.id),0),id LIMIT 2
  `,[workflowNames,draftReviewPath,scheduledEvaluationDefinition.name])).rows;
  const runner=researchRunner(db);
  const valuations=closeValuationCronEnabled()
   ? tickCloseValuations(db).catch(()=>({inspected:0,recorded:0,waiting:0,errors:1}))
   : Promise.resolve(null);
  const [outcomes,reportWork,paperPoll,closeValuations,marketRecovery]=await Promise.all([
   Promise.allSettled(jobs.map(j=>advanceResearchJob(runner,j.id))),
   valuations.then(()=>tickDailyReports(db)).catch(()=>({queued:0,published:0,failures:1})),
   pollActivePaperDispatch(db).catch(()=>{logger.warn('Paper polling unavailable');return false}),
   valuations,
   operationalFlags().marketCron?syncMarket(db,{resumeOnly:true,signal:AbortSignal.timeout(35000)})
    .catch(()=>({status:'unavailable',failures:[]})):null
  ]);
  if(reportWork.failures)logger.warn('Daily report work incomplete',reportWork);
  if(evaluations?.errors)logger.warn('Scheduled evaluation dispatch incomplete',{errors:evaluations.errors});
  if(closeValuations?.errors||closeValuations?.waiting)logger.warn('Scheduled portfolio valuation incomplete',closeValuations);
  if(marketRecovery?.failures.length||['failed','unavailable'].includes(marketRecovery?.status)){
   logger.warn('Market workflow recovery incomplete',marketRecovery);
  }
  return Response.json({dispatched,paperPoll,evaluations,closeValuations,marketRecovery,inspected:jobs.length,advanced:outcomes.filter(x=>x.status==='fulfilled'&&x.value).length,errors:outcomes.filter(x=>x.status==='rejected').length,reports:reportWork});
 }catch{return Response.json({error:'Worker unavailable'},{status:503})}});
}
