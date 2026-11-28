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
  if(result.errors||result.deferred)logger.warn('Market synchronization incomplete',result);
  return Response.json(result,{status:result.errors||result.deferred?503:200});
 });
}
