import {access,forbidden} from '../../../lib/access.mjs';
import {healthReport} from '../../../lib/operations.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req){const subject=await access(req,'research.read');if(!subject||subject.local)return forbidden();const report=await healthReport();return Response.json(report,{status:report.status==='unhealthy'?503:200,headers:{'Cache-Control':'no-store'}})}
