import { access, forbidden } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { audited } from '../../../lib/operations.mjs';
import { getResearchSource, importResearchSource, listResearchSources, searchResearchSources, SourceInputError } from '../../../lib/research-sources.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const errorResponse = error => error instanceof SourceInputError
  ? json({ error: error.message }, error.status)
  : json({ error: 'Research sources are temporarily unavailable.' }, 503);

async function readImport(req) {
  const limit = 400 * 1024;
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json' || !req.body ||
      Number(req.headers.get('content-length')) > limit) {
    throw new SourceInputError('Expected a bounded JSON document.');
  }
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new SourceInputError('Import request is too large.', 413);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof SourceInputError) throw error;
    throw new SourceInputError('Invalid JSON document.');
  } finally {
    reader.releaseLock();
  }
}

export async function GET(req) {
  const subject = await access(req, 'research.read');
  if (!subject || subject.local) return forbidden();
  const db = runtimeDb();
  const query = new URL(req.url).searchParams;
  try {
    if (query.has('id')) {
      const document = await getResearchSource(db, subject, query.get('id'));
      return document ? json({ document }) : json({ error: 'Source version not found.' }, 404);
    }
    if (query.has('q')) return json(await searchResearchSources(db, subject, query.get('q'), query.get('category')));
    return json({ documents: await listResearchSources(db, subject) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req) {
  const subject = await access(req, 'research.review');
  if (!subject || subject.local) return forbidden();
  const db = runtimeDb();
  return audited('research.source.import', subject, async () => {
    try {
      const document = await importResearchSource(db, subject, await readImport(req), { signal: req.signal });
      return json({ document });
    } catch (error) {
      return errorResponse(error);
    }
  }, { db });
}
