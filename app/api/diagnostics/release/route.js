import { access, forbidden } from '../../../../lib/access.mjs';
import { runtimeDb } from '../../../../lib/db.mjs';
import { releaseReadiness } from '../../../../lib/release-readiness.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export async function GET(req) {
  const subject=await access(req,'risk.manage');
  if (!subject || subject.local) return forbidden();
  const result=await releaseReadiness(runtimeDb());
  return Response.json(result,{status:result.ready?200:503,headers:{'Cache-Control':'no-store'}});
}
