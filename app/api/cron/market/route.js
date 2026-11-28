import {timingSafeEqual} from 'node:crypto';
import {runtimeDb} from '../../../../lib/db.mjs';
import {audited} from '../../../../lib/operations.mjs';
import {syncMarket} from '../../../../lib/market-sync.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function GET(req){
 const secret=process.env.CRON_SECRET,a=Buffer.from(req.headers.get('authorization')??''),b=Buffer.from('Bearer '+secret);
 if(!secret||a.length!==b.length||!timingSafeEqual(a,b))return Response.json({error:'Forbidden'},{status:403});
 if(process.env.VERCEL_ENV!=='production'||process.env.LAB_MARKET_CRON_ENABLED!=='1')return Response.json({enabled:false});
 return audited('market.sync',{id:'market-cron'},async()=>{const result=await syncMarket(runtimeDb());return Response.json(result,{status:result.errors?503:200})});
}
