import { alpacaIncremental, alpacaAsset, alpacaCalendar } from './alpaca.mjs';
import { completedSessions, coverage, exchangeCalendar } from './exchange-calendar.mjs';
import { ingestionWindow } from './market-sync.mjs';

export const watchlistLimit = 25;

export function marketTicker(input) {
  if (typeof input !== 'string') return null;
  const symbol = input.trim().toUpperCase();
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) ? symbol : null;
}

export function eligibleMarketAsset(asset, symbol) {
  if (asset?.symbol !== symbol || asset.class !== 'us_equity' ||
      asset.status !== 'active' || asset.tradable !== true ||
      !['AMEX', 'ARCA', 'BATS', 'NYSE', 'NASDAQ', 'NYSEARCA', 'TXSE'].includes(asset.exchange)) return null;
  return { symbol, exchange: asset.exchange };
}

export async function readWatchlist(db, subject) {
  const { rows } = await db.query(
    'SELECT symbols FROM lab_personal_market_watchlists WHERE tenant_id=$1 AND identity_id=$2',
    [subject.tenantId, subject.id]
  );
  return rows[0]?.symbols ?? [];
}

export async function changeWatchlist(db, subject, symbol, action) {
  const args = [subject.tenantId, subject.id, symbol];
  if (action === 'remove') {
    const { rows } = await db.query(`
      UPDATE lab_personal_market_watchlists SET symbols=array_remove(symbols,$3)
      WHERE tenant_id=$1 AND identity_id=$2 RETURNING symbols
    `, args);
    return rows[0]?.symbols ?? [];
  }
  const { rows } = await db.query(`
    INSERT INTO lab_personal_market_watchlists AS watch (tenant_id,identity_id,symbols)
    VALUES($1,$2,ARRAY[$3]::text[])
    ON CONFLICT(tenant_id,identity_id) DO UPDATE
    SET symbols=CASE WHEN $3=ANY(watch.symbols) THEN watch.symbols ELSE array_append(watch.symbols,$3) END
    WHERE $3=ANY(watch.symbols) OR cardinality(watch.symbols)<$4
    RETURNING symbols
  `, [...args, watchlistLimit]);
  return rows[0]?.symbols ?? null;
}

export async function marketBrief(db, symbol, {
  now = new Date(), signal, loadAsset = alpacaAsset,
  loadCalendar = alpacaCalendar, loadBars = alpacaIncremental
} = {}) {
  const asset = eligibleMarketAsset(await loadAsset(symbol, signal, db), symbol);
  if (!asset) return null;
  const { start, end } = ingestionWindow(null, now);
  const calendar = await exchangeCalendar(db, start, end, (a, b) => loadCalendar(a, b, signal, db));
  const sessions = completedSessions(calendar, now);
  const latestExpected = sessions.at(-1)?.date ?? null;
  const response = latestExpected ? await loadBars({ symbol, benchmark: symbol, start, end: latestExpected }, signal, db) : null;
  if (response && (response.symbol !== symbol || response.feed !== 'iex' || response.adjustment !== 'split')) {
    throw Error('Invalid market brief provenance');
  }
  const closes = new Map(sessions.map(session => [session.date, session.close]));
  const bars = (response?.bars ?? []).filter(bar => closes.has(bar.date));
  const last = bars.at(-1);
  const { expected, observed, missing } = coverage(bars, sessions);
  return {
    ...asset, feed: 'iex', adjustment: 'split', source: 'Alpaca',
    priceStatus: !last ? 'unavailable' : last.date === latestExpected ? 'historical' : 'stale',
    latest: last ? { close: last.close, session: last.date, asOf: closes.get(last.date) } : null,
    coverage: { start, end, expected, observed, missing },
    series: bars.map(({ date, close }) => ({ date, close }))
  };
}
