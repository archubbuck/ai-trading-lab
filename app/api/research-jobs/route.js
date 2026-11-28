import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {researchRunner,publicStatus} from '../../../lib/research-workflows.mjs';
import {batchConfig} from '../../../lib/batch.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(req){
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 return audited('research.submit',subject,async()=>{
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const raw=await req.text();if(raw.length>16000)return reply({error:'Payload too large'},413);
  const input=JSON.parse(raw),config=batchConfig(input);
  if(typeof input.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(input.requestId))return reply({error:'Request ID required'},400);
  const id='research-'+(await import('node:crypto')).createHash('sha256').update(JSON.stringify([subject.tenantId,input.requestId])).digest('hex');
  const runner=researchRunner(db);
  await runner.start(id,'research-batch',1,config);
  await db.query('INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[id,subject.tenantId,subject.id]);
  if(!(await db.query('SELECT workflow_id FROM lab_workflow_access WHERE workflow_id=$1 AND tenant_id=$2',[id,subject.tenantId])).rowCount)return forbidden();
  return reply(publicStatus(await runner.inspect(id)),202);
 }catch{return reply({error:'Unable to submit research job'},400)}
});
}
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const r=await db.query("SELECT w.state FROM accelerate_workflows w JOIN lab_workflow_access a ON a.workflow_id=w.id WHERE a.tenant_id=$1 AND w.state->'plan'->>'name'='research-batch' ORDER BY w.id DESC LIMIT 30",[subject.tenantId]);
  return reply({jobs:r.rows.map(x=>publicStatus(x.state))});
 }catch{return reply({error:'Unable to load research jobs'},503)}
}
