import {runtimeDb} from '../../../lib/db.mjs';
import {researchRunner,publicStatus} from '../../../lib/research-workflows.mjs';
import {batchConfig} from '../../../lib/batch.mjs';
import {demoAuthorization} from '../../../lib/sdk.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store'}});
async function allowed(){return process.env.LAB_LOCAL_DEMO==='1'&&await(await demoAuthorization()).can('local-demo','backtests.run')}
export async function POST(req){
 if(!await allowed())return reply({error:'Forbidden'},403);
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const raw=await req.text();if(raw.length>16000)return reply({error:'Payload too large'},413);
  const input=JSON.parse(raw),config=batchConfig(input);
  if(typeof input.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(input.requestId))return reply({error:'Request ID required'},400);
  const id='research-'+input.requestId;
  const runner=researchRunner(db);
  await runner.start(id,'research-batch',1,config);
  return reply(publicStatus(await runner.inspect(id)),202);
 }catch{return reply({error:'Unable to submit research job'},400)}
}
export async function GET(){
 if(!await allowed())return reply({error:'Forbidden'},403);
 try{
  const db=runtimeDb();if(!db)return reply({error:'Database required'},503);
  const r=await db.query("SELECT state FROM accelerate_workflows WHERE id LIKE 'research-%' AND state->'plan'->>'name'='research-batch' ORDER BY id DESC LIMIT 30");
  return reply({jobs:r.rows.map(x=>publicStatus(x.state))});
 }catch{return reply({error:'Unable to load research jobs'},503)}
}
