import { access,forbidden } from '../../../lib/access.mjs';
import { createPaperObserver } from '../../../lib/alpaca-paper.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { ExternalPaperOrderError,linkPaperBrokerOrder,syncPaperBrokerFills } from '../../../lib/paper-external-orders.mjs';
import { audited } from '../../../lib/operations.mjs';
import { BrokerMappingError,readBrokerReconciliation,reconcilePaperBroker } from '../../../lib/paper-broker-reconciliation.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const enabled=()=>process.env.VERCEL_ENV==='production' && process.env.LAB_PAPER_RECONCILIATION_ENABLED==='1';
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const failure=error=>(error instanceof BrokerMappingError || error instanceof ExternalPaperOrderError) ? json({error:error.message},error.status)
  : json({error:'Paper broker reconciliation is unavailable.'},503);

export async function GET(req) {
  const subject=await access(req,'risk.manage');
  if (!subject || subject.local) return forbidden();
  const bookId=new URL(req.url).searchParams.get('bookId');
  try { return json({enabled:enabled(),...await readBrokerReconciliation(runtimeDb(),{...subject,bookId})}); }
  catch (error) { return failure(error); }
}

export async function POST(req) {
  const subject=await access(req,'risk.manage');
  if (!subject || subject.local) return forbidden();
  if (!enabled()) return json({error:'Paper broker reconciliation is disabled.'},503);
  if (req.headers.get('content-type')?.split(';')[0]!=='application/json' ||
      Number(req.headers.get('content-length'))>1024) return json({error:'Expected a small JSON request.'},400);
  let input;
  try {
    const raw=await req.text();
    if (raw.length>1024) return json({error:'Expected a small JSON request.'},400);
    input=JSON.parse(raw);
  } catch { return json({error:'Invalid JSON request.'},400); }
  const action=input?.action??'reconcile';
  const audit={reconcile:'paper.broker.reconcile',link:'paper.broker.link',fills:'paper.broker.fills'};
  if (!Object.hasOwn(audit,action)) return json({error:'Unsupported broker operation.'},400);
  const db=runtimeDb();
  return audited(audit[action],subject,async()=>{
    try {
      const observer=createPaperObserver();
      const request={tenantId:subject.tenantId,actorId:subject.id,bookId:input?.bookId,requestId:input?.requestId,orderId:input?.orderId};
      if (action==='link') return json({result:await linkPaperBrokerOrder(db,request,{observer})});
      if (action==='fills') return json({result:await syncPaperBrokerFills(db,request,{observer})});
      return json({result:await reconcilePaperBroker(db,request,{observer})});
    } catch(error) { return failure(error); }
  },{db});
}
