import {audited} from '../../../../lib/operations.mjs';
import {access,forbidden} from '../../../../lib/access.mjs';
import {runtimeDb} from '../../../../lib/db.mjs';
import {researchRunner,publicStatus} from '../../../../lib/research-workflows.mjs';
export const runtime='nodejs';
export const maxDuration=60;
export const dynamic='force-dynamic';
const reply=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store'}});
async function context(req,params,permission){
 const subject=await access(req,permission);if(!subject||subject.local)return {error:forbidden()};
 const {id}=await params;if(!/^research-[a-f0-9]{64}$/.test(id))return {error:reply({error:'Not found'},404)};
 const db=runtimeDb();if(!db)return {error:reply({error:'Database required'},503)};
 if(!(await db.query('SELECT workflow_id FROM lab_workflow_access WHERE workflow_id=$1 AND tenant_id=$2',[id,subject.tenantId])).rowCount)return {error:reply({error:'Not found'},404)};
 const runner=researchRunner(db),state=await runner.inspect(id);
 if(!state||state.plan.name!=='research-batch')return {error:reply({error:'Not found'},404)};
 return {id,runner,state,db,subject};
}
export async function GET(req,{params}){
 try{const c=await context(req,params,'research.read');if(c.error)return c.error;
 const status=publicStatus(c.state);
 if(status.result?.id){const r=await c.db.query('SELECT b.payload FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id WHERE b.id=$1 AND a.tenant_id=$2',[status.result.id,c.subject.tenantId]);const p=r.rows[0]?.payload;if(p)status.cohorts=p.cohorts.map(rows=>rows.map(({run,control,...row})=>row))}
 return reply(status);
 }catch{return reply({error:'Unable to inspect job'},503)}
}
export async function POST(req,{params}){
 try{const c=await context(req,params,'backtests.run');if(c.error)return c.error;
 const raw=await req.text();if(raw.length>1024)return reply({error:'Payload too large'},413);
 const {action}=JSON.parse(raw);
 if(!['cancel','advance'].includes(action))return reply({error:'Unsupported action'},400);
 return audited(action==='cancel'?'research.cancel':'research.advance',c.subject,async()=>{if(action==='cancel')await c.runner.cancel(c.id);else await c.runner.tick(c.id);return reply(publicStatus(await c.runner.inspect(c.id)));});
 }catch{return reply({error:'Unable to advance job'},503)}
}
