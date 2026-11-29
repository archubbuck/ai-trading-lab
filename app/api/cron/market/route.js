import {timingSafeEqual} from 'node:crypto';
import {runtimeDb} from '../../../../lib/db.mjs';
import {audited,operationalFlags,operationalLogger} from '../../../../lib/operations.mjs';
import {syncMarket} from '../../../../lib/market-sync.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const logger=operationalLogger();
export async function GET(req){
 const secret=process.env.CRON_SECRET,a=Buffer.from(req.headers.get('authorization')??''),b=Buffer.from('Bearer '+secret);
 if(!secret||a.length!==b.length||!timingSafeEqual(a,b))return Response.json({error:'Forbidden'},{status:403});
 if(!operationalFlags().marketCron)return Response.json({enabled:false});
 return audited('market.sync',{id:'market-cron'},async()=>{
  const result=await syncMarket(runtimeDb());
  const failed=result.status==='failed'||result.failures.length>0;
  if(failed)logger.warn('Market synchronization incomplete',result);
  else logger.info('Market ingestion workflow',{workflowId:result.workflowId,status:result.status});
  return Response.json(result,{status:failed?503:result.status==='running'?202:200});
 });
}
