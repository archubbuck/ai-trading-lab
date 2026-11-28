import { access, forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { SourceInputError } from '../../../lib/research-sources.mjs';
import { readDailyReports, saveReportPreferences } from '../../../lib/daily-reports.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (body, status = 200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

export async function GET(req) {
  const subject = await access(req,'research.read');
  if (!subject || subject.local) return forbidden();
  try { return json(await readDailyReports(runtimeDb(),subject)); }
  catch { return json({error:'Daily reports are temporarily unavailable.'},503); }
}

export async function POST(req) {
  const subject = await access(req,'research.read');
  if (!subject || subject.local) return forbidden();
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(req.headers.get('content-length')) > 1024) return json({error:'Expected a small JSON request.'},400);
  const raw = await req.text();
  if (raw.length > 1024) return json({error:'Expected a small JSON request.'},400);
  let settings;
  try { settings=JSON.parse(raw); }
  catch { return json({error:'Invalid JSON request.'},400); }
  const db = runtimeDb();
  return audited('research.reports.preferences',subject,async()=>{
    try {
      await saveReportPreferences(db,subject,settings);
      return json(await readDailyReports(db,subject));
    } catch (error) {
      if (error instanceof SourceInputError) return json({error:error.message},error.status);
      return json({error:'Report preferences are temporarily unavailable.'},503);
    }
  },{db});
}
