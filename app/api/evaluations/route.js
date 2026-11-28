import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {normalizeQuery} from '../../../lib/market-data.mjs';
import {evaluateCatalog} from '../../../lib/catalog-evaluation.mjs';
import {saveBatch} from '../../../lib/batch-store.mjs';
import {money} from '../../../lib/sdk.mjs';
import {digest} from '../../../lib/datasets.mjs';
export const runtime='nodejs';
export const maxDuration=60;
export const dynamic='force-dynamic';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(req){
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 try{
 const raw=await req.text();if(raw.length>4000)return reply({error:'Payload too large'},413);
 const input=JSON.parse(raw),q=normalizeQuery(input);
 const signal=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
 const data=await alpacaHistory({...q,benchmarkSymbol:q.benchmark},signal);
 if(!data.datasetId)throw Error('Persisted dataset required');
 const result=evaluateCatalog({symbol:q.symbol,bars:data.bars,benchmark:data.benchmark,capital:100000,costBps:10},money,signal);
 result.datasetId=data.datasetId;result.source=data.source;result.feed=data.feed;result.adjustment=data.adjustment;result.benchmarkSymbol=q.benchmark;
 const id=await saveBatch(runtimeDb(),result,subject.tenantId);
 return reply({...result,id});
 }catch{return reply({error:'Evaluation failed; verify market data coverage and choose at least 441 sessions'},400)}
}
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();
 try{
 const db=runtimeDb(),id=new URL(req.url).searchParams.get('id');
 if(id){if(!/^[a-f0-9]{64}$/.test(id))return reply({error:'Invalid ID'},400);const r=(await db.query("SELECT b.payload FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id WHERE a.tenant_id=$1 AND b.id=$2 AND b.payload->>'mode'='catalog evaluation'",[subject.tenantId,id])).rows[0];if(!r)return reply({error:'Not found'},404);if(await digest(r.payload)!==id)throw Error('Integrity failure');return reply({...r.payload,id})}
 const rows=(await db.query("SELECT b.id,b.created_at,b.payload->'configuration' AS configuration FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id WHERE a.tenant_id=$1 AND b.payload->>'mode'='catalog evaluation' ORDER BY b.created_at DESC LIMIT 20",[subject.tenantId])).rows;
 return reply({evaluations:rows});
 }catch{return reply({error:'Evaluation storage unavailable'},503)}
}
