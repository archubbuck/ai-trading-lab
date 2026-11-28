import {batchConfig,runBatch} from '../../../lib/batch.mjs';
import {saveBatch,listBatches} from '../../../lib/batch-store.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
import {money,demoAuthorization} from '../../../lib/sdk.mjs';
export const runtime='nodejs';
export const maxDuration=60;
async function authorized(){return process.env.LAB_LOCAL_DEMO==='1'&&await (await demoAuthorization()).can('local-demo','backtests.run')}
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function GET(){if(!await authorized())return respond({error:'Forbidden'},403);try{return respond({batches:await listBatches(runtimeDb())})}catch{return respond({error:'Batch storage unavailable'},503)}}
export async function POST(req){
 if(!await authorized())return respond({error:'Forbidden'},403);
 try{
  const raw=await req.text();if(raw.length>16000)return respond({error:'Payload too large'},413);
  const config=batchConfig(JSON.parse(raw));
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
  const result=await runBatch(config,{load:alpacaHistory,money,signal});
  const id=await saveBatch(runtimeDb(),result);
  // Keep response bounded; full runs remain in persisted payload.
  return respond({...result,id,cohorts:result.cohorts.map(rows=>rows.map(({run,control,...row})=>row))});
 }catch{return respond({error:'Batch failed or timed out. Try fewer symbols or inspect the single-symbol endpoint.'},400)}
}
