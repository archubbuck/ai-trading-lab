import {runtimeDb} from '../../../../lib/db.mjs';
import {researchRunner,publicStatus} from '../../../../lib/research-workflows.mjs';
import {demoAuthorization} from '../../../../lib/sdk.mjs';
export const runtime='nodejs';
export const maxDuration=60;
export const dynamic='force-dynamic';
const reply=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store'}});
async function context(params){
 if(process.env.LAB_LOCAL_DEMO!=='1'||!await(await demoAuthorization()).can('local-demo','backtests.run'))return {error:reply({error:'Forbidden'},403)};
 const {id}=await params;if(!/^research-[a-f0-9-]{36}$/.test(id))return {error:reply({error:'Not found'},404)};
 const db=runtimeDb();if(!db)return {error:reply({error:'Database required'},503)};
 const runner=researchRunner(db),state=await runner.inspect(id);
 if(!state||state.plan.name!=='research-batch')return {error:reply({error:'Not found'},404)};
 return {id,runner,state,db};
}
export async function GET(req,{params}){
 try{const c=await context(params);if(c.error)return c.error;
 const status=publicStatus(c.state);
 if(status.result?.id){const r=await c.db.query('SELECT payload FROM lab_backtest_batches WHERE id=$1',[status.result.id]);const p=r.rows[0]?.payload;if(p)status.cohorts=p.cohorts.map(rows=>rows.map(({run,control,...row})=>row))}
 return reply(status);
 }catch{return reply({error:'Unable to inspect job'},503)}
}
export async function POST(req,{params}){
 try{const c=await context(params);if(c.error)return c.error;
 const raw=await req.text();if(raw.length>1024)return reply({error:'Payload too large'},413);
 const {action}=JSON.parse(raw);
 if(action==='cancel')await c.runner.cancel(c.id);
 else if(action==='advance')await c.runner.tick(c.id);
 else return reply({error:'Unsupported action'},400);
 return reply(publicStatus(await c.runner.inspect(c.id)));
 }catch{return reply({error:'Unable to advance job'},503)}
}
