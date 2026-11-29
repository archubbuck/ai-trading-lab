import {singleAssetSpecs} from '../../../lib/strategy-specs.mjs';
import { access,forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import {
  advanceScheduledEvaluation,inspectScheduledEvaluations,queueScheduledEvaluation,
  saveScheduledEvaluation,ScheduledEvaluationError
} from '../../../lib/scheduled-evaluations.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const failure=error=>error instanceof ScheduledEvaluationError?json({error:error.code},error.status):
  json({error:'Scheduled evaluation unavailable.'},503);

export async function GET(req) {
  const subject=await access(req,'research.review');
  if (!subject || subject.local) return forbidden();
  try {
    const db=runtimeDb();
    const dashboard=await inspectScheduledEvaluations(db,subject);
    const {rows}=await db.query(`
      SELECT strategy_id AS id,version FROM lab_strategy_review WHERE tenant_id=$1
        AND state='approved' AND strategy_id<>'benchmark' ORDER BY strategy_id,version
    `,[subject.tenantId]);
    return json({...dashboard,approved:rows.filter(row=>singleAssetSpecs.some(spec=>spec.id===row.id&&spec.version===row.version))});
  } catch(error) { return failure(error); }
}

export async function POST(req) {
  const subject=await access(req,'research.review');
  if (!subject || subject.local) return forbidden();
  if (req.headers.get('content-type')?.split(';')[0]!=='application/json' ||
      Number(req.headers.get('content-length'))>2048) return json({error:'Expected a small JSON request.'},400);
  let input;
  try {
    const raw=await req.text();
    if (raw.length>2048) return json({error:'Expected a small JSON request.'},400);
    input=JSON.parse(raw);
  } catch { return json({error:'Invalid JSON request.'},400); }
  const db=runtimeDb();
  return audited('research.evaluation.schedule',subject,async()=>{
    try {
      if (input?.action==='save') await saveScheduledEvaluation(db,subject,input);
      else if (input?.action==='queue') await queueScheduledEvaluation(db,subject);
      else if (input?.action==='advance') await advanceScheduledEvaluation(db,subject,input.id);
      else return json({error:'Unsupported action.'},400);
      return json(await inspectScheduledEvaluations(db,subject));
    } catch(error) { return failure(error); }
  },{db});
}
