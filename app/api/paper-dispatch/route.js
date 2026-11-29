import { access,forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { readBrokerReconciliation } from '../../../lib/paper-broker-reconciliation.mjs';
import {
  advancePaperDispatch,armPaperDispatch,cancelPaperDispatch,PaperDispatchError,
  paperDispatchDependencies,paperDispatchEnabled,queuePaperDispatch,readPaperDispatch
} from '../../../lib/paper-dispatch.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});

export async function GET(req) {
  const subject=await access(req,'research.read');
  if (!subject || subject.local) return forbidden();
  const params=new URL(req.url).searchParams;
  const bookId=params.get('bookId'),orderId=params.get('orderId');
  try {
    const db=runtimeDb(), scope={...subject,bookId,orderId};
    const {mapped}=await readBrokerReconciliation(db,scope);
    return json({enabled:paperDispatchEnabled(),mapped,dispatch:orderId?await readPaperDispatch(db,scope):null});
  } catch { return json({error:'Portfolio dispatch unavailable.'},404); }
}

export async function POST(req) {
  if (req.headers.get('content-type')?.split(';')[0]!=='application/json' ||
      Number(req.headers.get('content-length'))>1024) return json({error:'Expected a small JSON request.'},400);
  let input;
  try {
    const raw=await req.text();
    if (raw.length>1024) return json({error:'Expected a small JSON request.'},400);
    input=JSON.parse(raw);
  } catch { return json({error:'Invalid JSON request.'},400); }
  const {action,bookId,orderId}=input??{};
  const permissions={arm:'risk.manage',queue:'paper.execute',advance:'paper.execute',cancel:'risk.manage'};
  if (!Object.hasOwn(permissions,action)) return json({error:'Unsupported paper operation.'},400);
  const subject=await access(req,permissions[action]);
  if (!subject || subject.local) return forbidden();
  if (!paperDispatchEnabled()) return json({error:'External paper execution is disabled.'},503);
  const db=runtimeDb();
  const scope={tenantId:subject.tenantId,actorId:subject.id,bookId,orderId};
  if (action!=='arm' && typeof orderId!=='string') return json({error:'Choose an approved order.'},400);
  return audited('paper.dispatch.'+action,subject,async()=>{
    try {
      if (action==='queue') return json(await queuePaperDispatch(db,scope),202);
      const options=paperDispatchDependencies(db);
      if (action==='arm') {
        const result=await armPaperDispatch(db,scope,options);
        return json(result,result.armed?200:409);
      }
      if (action==='cancel') return json(await cancelPaperDispatch(db,scope,options));
      const result=await advancePaperDispatch(db,scope,options);
      return result?json(result):json({error:'Dispatch not found.'},404);
    } catch (error) {
      return error instanceof PaperDispatchError?json({error:error.code},error.status):json({error:'Paper dispatch unavailable.'},503);
    }
  },{db});
}
