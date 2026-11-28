import { access, forbidden } from '../../../lib/access.mjs';
import { alpacaAsset } from '../../../lib/alpaca.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { changeWatchlist, eligibleMarketAsset, marketBrief, marketTicker, readWatchlist } from '../../../lib/market-watch.mjs';
import { audited } from '../../../lib/operations.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req) {
  const subject = await access(req, 'research.read');
  if (!subject || subject.local) return forbidden();
  const db = runtimeDb();
  const query = new URL(req.url).searchParams.get('symbol');
  if (query !== null && !marketTicker(query)) return json({ error: 'Enter a valid ticker.' }, 400);
  try {
    if (query === null) return json({ symbols: await readWatchlist(db, subject) });
    const asset = await marketBrief(db, marketTicker(query), { signal: req.signal });
    return asset ? json(asset) : json({ error: 'No eligible US equity or ETF found.' }, 404);
  } catch {
    return json({ error: 'Market data is temporarily unavailable.' }, 503);
  }
}

export async function POST(req) {
  const subject = await access(req, 'research.read');
  if (!subject || subject.local) return forbidden();
  const requestType = req.headers.get('content-type')?.split(';')[0].trim();
  if (requestType !== 'application/json' || Number(req.headers.get('content-length')) > 1024) {
    return json({ error: 'Expected a small JSON request.' }, 400);
  }
  const raw = await req.text();
  if (raw.length > 1024) return json({ error: 'Expected a small JSON request.' }, 400);
  let input;
  try { input = JSON.parse(raw); } catch { return json({ error: 'Invalid request.' }, 400); }
  const symbol = marketTicker(input?.symbol);
  if (!symbol || !['add', 'remove'].includes(input?.action)) return json({ error: 'Invalid watchlist action.' }, 400);
  const db = runtimeDb();
  return audited('market.watch', subject, async () => {
    if (input.action === 'add' && !eligibleMarketAsset(await alpacaAsset(symbol, req.signal, db), symbol)) {
      return json({ error: 'No eligible US equity or ETF found.' }, 404);
    }
    const symbols = await changeWatchlist(db, subject, symbol, input.action);
    return symbols ? json({ symbols }) : json({ error: 'Your watchlist is full.' }, 409);
  }, { db });
}
