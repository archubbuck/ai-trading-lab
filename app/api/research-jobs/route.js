import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {submitResearchJob,researchWorkflowNames,publicStatus} from '../../../lib/research-workflows.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(req){
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 return audited('research.submit',subject,async()=>{
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const raw=await req.text();if(raw.length>1800000)return reply({error:'Payload too large'},413);
  const input=JSON.parse(raw);
  if(!input?.dataset&&raw.length>16000)return reply({error:'Payload too large'},413);
  const job=await submitResearchJob(db,subject,input);
  return job?reply(job,202):reply({error:'Saved run not found'},404);
 }catch{return reply({error:'Unable to submit research job'},400)}
});
}
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const r=await db.query(`
   SELECT w.state FROM accelerate_workflows w JOIN lab_workflow_access a ON a.workflow_id=w.id
   WHERE a.tenant_id=$1 AND w.state->'plan'->>'name'=ANY($2::text[])
   ORDER BY (SELECT min(cursor) FROM accelerate_workflow_history h WHERE h.instance_id=w.id) DESC NULLS LAST,w.id DESC LIMIT 30
  `,[subject.tenantId,researchWorkflowNames]);
  return reply({jobs:r.rows.map(x=>publicStatus(x.state))});
 }catch{return reply({error:'Unable to load research jobs'},503)}
}
