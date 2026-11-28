import { createPostgresUsageBudgetStore } from '@accelerate/ai/usage/postgres';
import { access, forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { monthlyDraftBudgetId, researchAiConfig } from '../../../lib/research-ai.mjs';
import { SourceInputError } from '../../../lib/research-sources.mjs';
import { advanceDraftJob, cancelDraftJob, listDraftJobs, readDraftJob, reviewDraftJob, submitDraftJob } from '../../../lib/draft-workflows.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failed = error => error instanceof SourceInputError
  ? json({ error: error.message }, error.status)
  : json({ error: 'Research draft jobs are temporarily unavailable.' }, 503);

async function body(req) {
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(req.headers.get('content-length')) > 4096) throw new SourceInputError('Expected a small JSON request.');
  const raw = await req.text();
  if (raw.length > 4096) throw new SourceInputError('Expected a small JSON request.');
  let value;
  try { value = JSON.parse(raw); }
  catch { throw new SourceInputError('Invalid JSON request.'); }
  if (!value || typeof value.id !== 'string') throw new SourceInputError('Select a source or draft job.');
  return value;
}

export async function GET(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  const db = runtimeDb();
  const id = new URL(req.url).searchParams.get('id');
  try {
    if (id !== null) {
      const job = await readDraftJob(db, subject, id);
      return job ? json({ job }) : json({ error: 'Draft job not found.' }, 404);
    }
    const config = researchAiConfig();
    const report = config && await createPostgresUsageBudgetStore(db).report(monthlyDraftBudgetId(new Date()));
    return json({ enabled: Boolean(report?.availableMicros > 0n), jobs: await listDraftJobs(db, subject) });
  } catch (error) { return failed(error); }
}

export async function POST(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  const config = researchAiConfig();
  if (!config) return json({ error: 'AI research is disabled.' }, 503);
  const db = runtimeDb();
  return audited('research.draft.queue', subject, async () => {
    try {
      const input = await body(req);
      const report = await createPostgresUsageBudgetStore(db).report(monthlyDraftBudgetId(new Date()));
      if (!(report?.availableMicros > 0n)) return json({ error: 'Research budget is exhausted or missing.' }, 409);
      return json({ job: await submitDraftJob(db, subject, input, config) }, 202);
    } catch (error) { return failed(error); }
  }, { db });
}

export async function PATCH(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  const db = runtimeDb();
  let input;
  try { input = await body(req); }
  catch (error) { return failed(error); }
  const actions = {
    advance: () => advanceDraftJob(db, subject, input.id),
    cancel: () => cancelDraftJob(db, subject, input.id),
    review: () => reviewDraftJob(db, subject, input.id, input.decision, input.reason)
  };
  if (!Object.hasOwn(actions, input.action)) return json({ error: 'Unsupported action.' }, 400);
  return audited('research.draft.' + input.action, subject, async () => {
    try {
      const job = await actions[input.action]();
      return job ? json({ job }) : json({ error: 'Draft job not found.' }, 404);
    } catch (error) { return failed(error); }
  }, { db });
}
