import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {batchConfig,runBatch} from '../../../lib/batch.mjs';
import {saveBatch,batchPage,batchModes,isBatchId,getBatch} from '../../../lib/batch-store.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {money} from '../../../lib/sdk.mjs';
export const runtime='nodejs';
export const maxDuration=60;
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function GET(req){
 const subject=await access(req,'research.read');
 if(!subject)return forbidden();
 const params=new URL(req.url).searchParams;
 const id=params.get('id'),cursor=params.get('cursor'),mode=params.get('mode'),status=params.get('status');
 if((id!==null&&!isBatchId(id))||(cursor!==null&&!isBatchId(cursor))||
    (mode!==null&&!batchModes.includes(mode))||(status!==null&&!['complete','partial','failed'].includes(status))){
  return respond({error:'Invalid saved run filter'},400);
 }
 try{
  const db=subject.local?null:runtimeDb();
  if(id){
   const artifact=await getBatch(db,subject.tenantId,id);
   if(!artifact)return respond({error:'Saved run not found'},404);
   const bytes=new TextEncoder().encode(JSON.stringify({id,artifact}));
   let offset=0;
   const stream=new ReadableStream({pull(controller){
    const next=Math.min(offset+65536,bytes.length);
    controller.enqueue(bytes.subarray(offset,next));
    offset=next;
    if(offset===bytes.length)controller.close();
   }});
   return new Response(stream,{headers:{
    'Cache-Control':'no-store',
    'Content-Type':'application/json; charset=utf-8',
    'Content-Disposition':'attachment; filename="run-'+id+'.json"'
   }});
  }
  return respond(await batchPage(db,subject.tenantId,{cursor,mode,status}));
 }catch{return respond({error:'Batch storage unavailable'},503)}
}
export async function POST(req){
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 return audited('batch.run',subject,async()=>{
 try{
  const raw=await req.text();if(raw.length>16000)return respond({error:'Payload too large'},413);
  const config=batchConfig(JSON.parse(raw));
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
  const result=await runBatch(config,{load:alpacaHistory,money,signal});
  const id=await saveBatch(runtimeDb(),result,subject.tenantId);
  // Keep response bounded; full runs remain in persisted payload.
  return respond({...result,id,cohorts:result.cohorts.map(rows=>rows.map(({run,control,...row})=>row))});
 }catch{return respond({error:'Batch failed or timed out. Try fewer symbols or inspect the single-symbol endpoint.'},400)}
});
}
