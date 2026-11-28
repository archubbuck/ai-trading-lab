import { createPostgresUsageBudgetStore } from '@accelerate/ai/usage/postgres';
import { access, forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { generateResearchDraft, monthlyDraftBudgetId, researchAiConfig } from '../../../lib/research-ai.mjs';
import { SourceInputError } from '../../../lib/research-sources.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  if (!researchAiConfig()) return json({ enabled: false });
  try {
    const report = await createPostgresUsageBudgetStore(runtimeDb()).report(monthlyDraftBudgetId(new Date()));
    return json({ enabled: Boolean(report?.availableMicros > 0n) });
  } catch {
    return json({ error: 'Research budget is unavailable.' }, 503);
  }
}

export async function POST(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  const config = researchAiConfig();
  if (!config) return json({ error: 'AI research is disabled.' }, 503);
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(req.headers.get('content-length')) > 1024) return json({ error: 'Expected a small JSON request.' }, 400);
  const raw = await req.text();
  if (raw.length > 1024) return json({ error: 'Expected a small JSON request.' }, 400);
  let input;
  try { input = JSON.parse(raw); }
  catch { return json({ error: 'Invalid JSON request.' }, 400); }
  if (!input || typeof input.id !== 'string') return json({ error: 'Select a source passage.' }, 400);
  const db = runtimeDb();
  return audited('research.draft.generate', subject, async () => {
    try {
      return json({ draft: await generateResearchDraft(db, subject, input, { config, signal: req.signal }) });
    } catch (error) {
      if (error instanceof SourceInputError) return json({ error: error.message }, error.status);
      if (error?.code === 'BUDGET_EXHAUSTED') return json({ error: 'Research budget is exhausted or missing for this month.' }, 409);
      if (error?.code === 'DUPLICATE_RESERVATION') return json({ error: 'This draft already has a recorded attempt.' }, 409);
      if (error?.name === 'StructuredOutputError') return json({ error: 'The draft could not be validated against the source.' }, 422);
      return json({ error: 'Research drafting is temporarily unavailable.' }, 503);
    }
  }, { db });
}
