import {access,forbidden} from '../../../../lib/access.mjs';
import {alpacaHistory} from '../../../../lib/alpaca.mjs';
import {runtimeDb} from '../../../../lib/db.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export async function GET(req){
 const headers={'Cache-Control':'no-store'};
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 if(process.env.VERCEL_ENV!=='production')return Response.json({error:'Production diagnostic only'},{status:403,headers});
 try{
 if(!runtimeDb())throw Error('Database unavailable');
 const q={symbol:'AAPL',benchmarkSymbol:'SPY',start:'2024-01-01',end:'2025-01-01'};
 const data=await alpacaHistory(q,req.signal);
 const cached=await alpacaHistory(q,req.signal);
 if(!data.datasetId||data.datasetId!==cached.datasetId||!cached.cacheHit)throw Error('Dataset persistence verification failed');
 return Response.json({source:data.source,feed:data.feed,adjustment:data.adjustment,observations:data.bars.length,datasetId:data.datasetId,initialCacheHit:data.cacheHit,repeatCacheHit:cached.cacheHit},{headers});
 }catch(e){
 const known=['Alpaca credentials are not configured on the server.','Alpaca credentials or market data permission rejected.','Alpaca credentials unavailable','Alpaca calendar permission rejected.','Exchange calendar unavailable','Alpaca rate limit reached; retry later.','Market data request limit reached. Retry later.','Market data request limit reached','Market data transport failed.','Historical IEX coverage differs from the exchange calendar.','Dataset persistence verification failed','Database unavailable'];
 return Response.json({error:known.includes(e?.message)?e.message:'Market data or persistence check failed'},{status:503,headers});
 }
}
