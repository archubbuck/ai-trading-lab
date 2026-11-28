import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {listStrategies,reviewStrategy} from '../../../lib/strategy-registry.mjs';
import {strategySpecs,canTransition} from '../../../lib/strategy-specs.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject)return forbidden();
 try{
 const strategies=subject.local?strategySpecs.map(spec=>({id:spec.id,version:spec.version,spec,state:'candidate'})):await listStrategies(runtimeDb(),subject.tenantId);
 const reviewer=subject.local?null:await access(req,'research.review');
 return reply({strategies,canReview:!!reviewer&&reviewer.id===subject.id&&reviewer.tenantId===subject.tenantId});
 }catch{return reply({error:'Strategy registry unavailable'},503)}
}
export async function POST(req){
 const subject=await access(req,'research.review');if(!subject||subject.local)return forbidden();
 try{
 const raw=await req.text();if(raw.length>8000)return reply({error:'Payload too large'},413);
 const input=JSON.parse(raw);
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['id','version','from','to','evidence'].includes(k))||!strategySpecs.some(s=>s.id===input.id&&s.version===input.version)||!canTransition(input.from,input.to)||typeof input.evidence!=='string'||!input.evidence.trim()||input.evidence.length>1000)return reply({error:'Invalid review request'},400);
 const state=await reviewStrategy(runtimeDb(),{tenantId:subject.tenantId,actorId:subject.id,id:input.id,version:input.version,from:input.from,to:input.to,evidence:input.evidence.trim()});
 return reply({state});
 }catch(e){if(e?.message==='Invalid strategy lifecycle transition'||e?.message==='Strategy review changed')return reply({error:'Review state changed or transition denied; refresh registry'},409);if(e instanceof SyntaxError)return reply({error:'Invalid JSON'},400);return reply({error:'Strategy review unavailable'},503)}
}
