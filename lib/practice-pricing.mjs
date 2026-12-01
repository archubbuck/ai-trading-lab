import { createHttpClient } from '@accelerate/http/client';
import { alpacaCalendar, alpacaAsset, practiceAlpacaData } from './alpaca.mjs';
import { exchangeCalendar } from './exchange-calendar.mjs';
import { withMarketLease } from './market-coordination.mjs';
import { additionalInstruments, stockInstrument, units } from './practice-instruments.mjs';
import { stockPrices, stockSymbol } from './stocks.mjs';

const day = 86_400_000;
const propertyRefresh = 2 * day;
const salesRefresh = 30 * day;
const propertyExpiry = 3 * day;
const quoteExpiry = 30_000;
const easternDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const validPrice = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e9;
const normalizedAddress = value => typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

export function tradingEnabled(kind) {
  return (process.env.LAB_PRACTICE_TRADING ?? '').split(',').map(item => item.trim()).includes(kind);
}

export async function resolveInstrument(db, id, signal) {
  const known = additionalInstruments.find(item => item.id === id);
  if (known) return known;
  const symbol = id.startsWith('stock:') ? id.slice(6).toUpperCase() : '';
  if (!stockSymbol.test(symbol) || symbol.length > 10) return null;
  const asset = await alpacaAsset(symbol, signal, db);
  if (asset?.symbol !== symbol || asset.class !== 'us_equity' || asset.status !== 'active' || asset.tradable !== true) return null;
  return stockInstrument(asset);
}

export function reserveRentCastRequest(db, instrumentId, resource) {
  return db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('lab-practice-rentcast-budget', 0))");
    const { rows } = await tx.query(`
      INSERT INTO lab_practice_rentcast_requests (instrument_id,resource)
      SELECT $1,$2
      WHERE (SELECT count(*) FROM lab_practice_rentcast_requests
        WHERE requested_at > now() - interval '31 days') < 50
      AND NOT EXISTS (SELECT 1 FROM lab_practice_rentcast_requests
        WHERE instrument_id=$1 AND resource=$2
        AND requested_at > now() - interval '6 hours')
      RETURNING requested_at
    `, [instrumentId, resource]);
    return rows.length > 0;
  });
}

async function rentCast(db, instrumentId, path, query, signal) {
  if (!await reserveRentCastRequest(db, instrumentId, path)) return null;
  const client = createHttpClient({
    baseUrl: 'https://api.rentcast.io', timeoutMs: 5000, maxResponseBytes: 200000,
    fetch: (url, options) => fetch(url, { ...options, redirect: 'error', cache: 'no-store' })
  });
  let result;
  try {
    result = await client.send({
      method: 'GET', url: '/v1/' + path + '?' + new URLSearchParams(query), signal,
      headers: { 'X-Api-Key': process.env.RENTCAST_API_KEY.trim(), accept: 'application/json' }
    });
  } catch {
    const error = Error('RentCast transport or response decoding failed');
    error.rentCastReason = 'TRANSPORT_OR_DECODE';
    throw error;
  }
  if (result.status !== 200) {
    const error = Error('RentCast request rejected');
    error.rentCastReason = 'HTTP_' + result.status;
    throw error;
  }
  return result.body;
}

function datedPrices(items) {
  return items.filter(item => validPrice(item.price) && typeof item.date === 'string' && Number.isFinite(Date.parse(item.date)))
    .map(item => ({ date: item.date.slice(0, 10), close: item.price }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function propertyMarks(db, instrument, signal, now = Date.now()) {
  if (!db) return [];
  const read = async () => (await db.query(
    'SELECT observed_at,payload FROM lab_practice_property_marks WHERE instrument_id=$1 ORDER BY observed_at DESC LIMIT 120',
    [instrument.id]
  )).rows;
  let rows = await read();
  if (!rows.length && !process.env.RENTCAST_API_KEY?.trim()) {
    console.warn('RentCast valuation unavailable', { reason: 'MISSING_KEY' });
  }
  if (process.env.RENTCAST_API_KEY?.trim() && (!rows.length || now - new Date(rows[0].observed_at).getTime() >= propertyRefresh)) {
    try {
      await withMarketLease(db, 'practice-property:' + instrument.id, async () => {
        rows = await read();
        if (rows.length && now - new Date(rows[0].observed_at).getTime() < propertyRefresh) return;
        const address = instrument.name.replace(/ (\d{5})$/, ', $1');
        const body = await rentCast(db, instrument.id, 'avm/value', { address, compCount: '5' }, signal);
        if (body === null) return;
        if (!validPrice(body?.price) || normalizedAddress(body?.subjectProperty?.formattedAddress) !== normalizedAddress(address)) {
          const error = Error('RentCast valuation was invalid or unmatched');
          error.rentCastReason = !validPrice(body?.price) ? 'INVALID_ESTIMATE' : 'ADDRESS_MISMATCH';
          throw error;
        }
        const previous = rows[0]?.payload;
        let sales = previous?.sales ?? [];
        let salesFetchedAt = previous?.salesFetchedAt ?? (sales.length ? rows[0].observed_at : null);
        if (!salesFetchedAt || now - new Date(salesFetchedAt).getTime() >= salesRefresh) {
          const records = await rentCast(db, instrument.id, 'properties', { address, limit: '1' }, signal).catch(() => null);
          const record = Array.isArray(records)
            ? records.find(item => normalizedAddress(item.formattedAddress) === normalizedAddress(address))
            : null;
          if (record) {
            sales = datedPrices(Object.values(record.history ?? {}).map(item => ({ date: item.date, price: item.price })));
            salesFetchedAt = new Date().toISOString();
          }
        }
        const payload = {
          price: body.price,
          comparables: (Array.isArray(body.comparables) ? body.comparables : []).slice(0, 5)
            .filter(item => typeof item.formattedAddress === 'string' && validPrice(item.price))
            .map(item => ({ address: item.formattedAddress, price: item.price })),
          sales, salesFetchedAt
        };
        await db.query('INSERT INTO lab_practice_property_marks (instrument_id,observed_at,payload) VALUES ($1,$2,$3)',
          [instrument.id, new Date().toISOString(), JSON.stringify(payload)]);
        rows = await read();
      }, { signal });
    } catch (error) {
      console.warn('RentCast valuation unavailable', {
        instrumentId: instrument.id, reason: error?.rentCastReason ?? 'STORAGE_OR_LEASE'
      });
    }
  }
  return rows.map(row => ({ ...row.payload, observedAt: new Date(row.observed_at).toISOString() }));
}

export async function cryptoHistory(db, instrument, signal, now = Date.now()) {
  const end = new Date(now).toISOString().slice(0, 10);
  const start = new Date(Date.parse(end) - 45 * day).toISOString().slice(0, 10);
  const data = await practiceAlpacaData(db, 'crypto', instrument.symbol, { start, end }, signal);
  return stockPrices(data?.bars?.[instrument.symbol] ?? []).filter(point => point.date < end);
}

export function eligibleObservation({ kind, observedAt, now, session, bid, ask }) {
  const age = now - Date.parse(observedAt);
  if (!Number.isFinite(age) || age < 0 || age > (kind === 'property' ? propertyExpiry : quoteExpiry)) return false;
  if (!validPrice(bid) || !validPrice(ask) || bid > ask) return false;
  if (kind !== 'stock') return true;
  return Boolean(session && Date.parse(session.open) <= now && now < Date.parse(session.close) &&
    Date.parse(observedAt) >= Date.parse(session.open));
}

export async function executionFor(db, instrument, side, signal) {
  let bid, ask, observedAt, source, session;
  if (instrument.kind === 'property') {
    const [latest] = await propertyMarks(db, instrument, signal);
    bid = ask = latest?.price;
    observedAt = latest?.observedAt;
    source = 'RentCast';
  } else {
    if (instrument.kind === 'stock') {
      const date = easternDate.format(new Date());
      [session] = await exchangeCalendar(db, date, date, (start, end) => alpacaCalendar(start, end, signal, db));
    }
    const data = await practiceAlpacaData(db, instrument.kind, instrument.symbol, null, signal);
    const quote = data?.quotes?.[instrument.symbol];
    ({ bp: bid, ap: ask, t: observedAt } = quote ?? {});
    source = instrument.kind === 'stock' ? 'Alpaca IEX' : 'Alpaca US crypto';
  }
  const now = Date.now();
  if (!eligibleObservation({ kind: instrument.kind, observedAt, now, session, bid, ask })) return null;
  return {
    instrumentId: instrument.id, priceUsd: (side === 'buy' ? ask : bid).toFixed(8),
    quantityIncrementAtoms: instrument.kind === 'stock' ? String(units) : '1',
    source, observationId: [source, instrument.id, observedAt, bid, ask].join(':'),
    observedAt, filledAt: new Date(now).toISOString(),
    expiresAt: Math.min(
      Date.parse(observedAt) + (instrument.kind === 'property' ? propertyExpiry : quoteExpiry),
      session ? Date.parse(session.close) : Infinity
    )
  };
}

export function priceWithinTolerance(confirmed, current) {
  if (typeof confirmed !== 'string' || !/^\d{1,9}(\.\d{1,8})?$/.test(confirmed)) return false;
  const amount = Number(confirmed);
  return amount > 0 && Math.abs(Number(current) - amount) <= amount * .005;
}
