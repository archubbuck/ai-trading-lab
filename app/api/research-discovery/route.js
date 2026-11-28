import { access, forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { SourceInputError } from '../../../lib/research-sources.mjs';
import { advanceDiscovery, inspectDiscovery, queueManualDiscovery, reviewDiscoveryCandidate, saveDiscoverySchedule } from '../../../lib/research-discovery.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failed = error => error instanceof SourceInputError
  ? json({ error: error.message }, error.status)
  : json({ error: 'Source discovery is temporarily unavailable.' }, 503);

export async function GET(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  try { return json(await inspectDiscovery(runtimeDb(), subject)); }
  catch (error) { return failed(error); }
}

export async function POST(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(req.headers.get('content-length')) > 4096) return json({ error: 'Expected a small JSON request.' }, 400);
  let input;
  try {
    const raw = await req.text();
    if (raw.length > 4096) return json({ error: 'Expected a small JSON request.' }, 400);
    input = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid JSON request.' }, 400);
  }
  const db = runtimeDb();
  return audited('research.discovery', subject, async () => {
    try {
      switch (input?.action) {
        case 'save': await saveDiscoverySchedule(db, subject, input); break;
        case 'queue': await queueManualDiscovery(db, subject); break;
        case 'advance': await advanceDiscovery(db, subject, input.id); break;
        case 'review': await reviewDiscoveryCandidate(db, subject, input); break;
        default: return json({ error: 'Unsupported action.' }, 400);
      }
      return json(await inspectDiscovery(db, subject));
    } catch (error) { return failed(error); }
  }, { db });
}
