import {operationalFlags,audited} from '../../../../lib/operations.mjs';
import {timingSafeEqual} from 'node:crypto';
import {runtimeDb} from '../../../../lib/db.mjs';
import {researchRunner,researchWorkflowNames,advanceResearchJob} from '../../../../lib/research-workflows.mjs';
export const runtime='nodejs';
export const maxDuration=60;
export const dynamic='force-dynamic';
function allowed(req){const secret=process.env.CRON_SECRET;if(!secret)return false;const a=Buffer.from(req.headers.get('authorization')??''),b=Buffer.from('Bearer '+secret);return a.length===b.length&&timingSafeEqual(a,b)}
export async function GET(req){
 if(!allowed(req))return Response.json({error:'Forbidden'},{status:403});
 if(!operationalFlags().researchCron)return Response.json({enabled:false});
 return audited('research.tick',{id:'research-cron'},async()=>{try{
  const db=runtimeDb();if(!db)throw Error('Database required');
  const jobs=(await db.query(`
   SELECT id FROM accelerate_workflows
   WHERE EXISTS (SELECT 1 FROM lab_workflow_access a WHERE a.workflow_id=accelerate_workflows.id)
    AND id LIKE 'research-%' AND state->'plan'->>'name'=ANY($1::text[])
    AND state->>'status' IN ('running','unwinding')
   ORDER BY COALESCE((SELECT max(cursor) FROM accelerate_workflow_history h WHERE h.instance_id=accelerate_workflows.id),0),id LIMIT 2
  `,[researchWorkflowNames])).rows;
  const runner=researchRunner(db);
  const outcomes=await Promise.allSettled(jobs.map(j=>advanceResearchJob(runner,j.id)));
  return Response.json({inspected:jobs.length,advanced:outcomes.filter(x=>x.status==='fulfilled'&&x.value).length,errors:outcomes.filter(x=>x.status==='rejected').length});
 }catch{return Response.json({error:'Worker unavailable'},{status:503})}});
}
