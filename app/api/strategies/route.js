import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {listStrategies} from '../../../lib/strategy-registry.mjs';
import {strategySpecs} from '../../../lib/strategy-specs.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req){const subject=await access(req,'research.read');if(!subject)return forbidden();try{const strategies=subject.local?strategySpecs.map(spec=>({id:spec.id,version:spec.version,spec,state:'candidate'})):await listStrategies(runtimeDb(),subject.tenantId);return Response.json({strategies},{headers:{'Cache-Control':'no-store'}})}catch{return Response.json({error:'Strategy registry unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}}
