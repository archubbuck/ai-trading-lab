import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { sameOrigin } from '../../../lib/access.mjs';
import { runtimeDb } from '../../../lib/db.mjs';
import { loadPractice, recentPracticeFills, savePractice, savePracticeTrade } from '../../../lib/practice-store.mjs';

import { applyPracticeTrade, practiceOrder } from '../../../lib/practice-trades.mjs';
import { cryptoHistory, executionFor, priceWithinTolerance, propertyMarks, resolveInstrument, tradingEnabled } from '../../../lib/practice-pricing.mjs';

import { getStockPrices } from '../../../lib/stock-directory.mjs';

export const dynamic = 'force-dynamic';

const maxBodyBytes = 8192;
const cookieLifetime = 60 * 60 * 24 * 365;
const ownerHash = token => createHash('sha256').update(token).digest('hex');

function cookieSettings(req) {
  const secure = Boolean(process.env.VERCEL) || new URL(req.url).protocol === 'https:';
  return {
    name: secure ? '__Host-lab-practice' : 'lab-practice',
    options: { secure, httpOnly: true, sameSite: 'lax', path: '/', maxAge: cookieLifetime }
  };
}

function tokenOf(req, name) {
  const value = req.cookies.get(name)?.value;
  return /^[a-f0-9]{64}$/.test(value ?? '') ? value : null;
}

function json(body, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function readBody(req) {
  const reader = req.body?.getReader();
  if (!reader) throw new Error('Body required');
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    reader.releaseLock();
  }
}

export async function GET(req) {
  const db = runtimeDb();
  if (!db) return json({ error: 'Practice storage unavailable' }, 503);
  const { name, options } = cookieSettings(req);
  const existing = tokenOf(req, name);
  const token = existing ?? randomBytes(32).toString('hex');
  try {
    const { account } = await loadPractice(db, ownerHash(token));
    if (new URL(req.url).searchParams.get('view') === 'marks') {
      if (!existing) return json({ error: 'Open your practice account first' }, 401);
      const entries = await Promise.all((account.positions ?? []).slice(0, 20).map(async ({ instrumentId }) => {
        try {
          if (instrumentId.startsWith('stock:')) {
            const point = (await getStockPrices(instrumentId.slice(6).toUpperCase())).at(-1);
            return point && [instrumentId, { price: point.close, date: point.date, label: 'Last close' }];
          }
          const instrument = await resolveInstrument(db, instrumentId, req.signal);
          if (!instrument) return null;
          if (instrument.kind === 'property') {
            const [point] = await propertyMarks(db, instrument, req.signal);
            return point && [instrumentId, { price: point.price, date: point.observedAt, label: 'RentCast estimate' }];
          }
          const quote = await executionFor(db, instrument, 'sell', req.signal).catch(() => null);
          if (quote) return [instrumentId, { price: quote.priceUsd, date: quote.observedAt, label: 'Latest bid' }];
          const point = (await cryptoHistory(db, instrument, req.signal)).at(-1);
          return point && [instrumentId, { price: point.close, date: point.date, label: 'Last close' }];
        } catch {
          return null;
        }
      }));
      return json(Object.fromEntries(entries.filter(Boolean)));
    }
    const fills = await recentPracticeFills(db, ownerHash(token));
    const response = json({ account, fills });
    response.cookies.set(name, token, options);
    return response;
  } catch {
    return json({ error: 'Practice storage unavailable' }, 503);
  }
}

export async function POST(req) {
  if (!sameOrigin(req)) return json({ error: 'Forbidden' }, 403);
  const token = tokenOf(req, cookieSettings(req).name);
  if (!token) return json({ error: 'Open your practice account first' }, 401);
  const db = runtimeDb();
  if (!db) return json({ error: 'Practice storage unavailable' }, 503);
  let input;
  try {
    input = await readBody(req);
  } catch {
    return json({ error: 'Invalid practice request' }, 400);
  }
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0) {
    return json({ error: 'Invalid practice revision' }, 400);
  }
  try {
    const owner = ownerHash(token);
    if (input.trade) return await trade(db, owner, input.trade, req.signal);
    const { status, account } = await savePractice(db, owner, input);
    return json({ account }, status);
  } catch {
    return json({ error: 'Practice storage unavailable' }, 503);
  }
}

async function trade(db, owner, input, signal) {
  const order = practiceOrder(input.order);
  if (!order || !['review', 'confirm'].includes(input.stage)) return json({ error: 'Invalid order' }, 422);
  async function replay() {
    if (input.stage !== 'confirm') return null;
    const prior = await db.query('SELECT 1 FROM lab_practice_fills WHERE owner_hash=$1 AND order_id=$2', [owner, order.id]);
    if (!prior.rows.length) return null;
    const result = await savePracticeTrade(db, owner, order, null);
    return json(result, result.status);
  }
  const replayed = await replay();
  if (replayed) return replayed;
  const kind = order.instrumentId.split(':')[0];
  if (!tradingEnabled(kind)) return json({ error: 'Order entry is paused for this asset.' }, 503);
  const instrument = await resolveInstrument(db, order.instrumentId, signal).catch(() => null);
  if (!instrument) return json({ error: 'This instrument is unavailable.' }, 422);
  const execution = await executionFor(db, instrument, order.side, signal).catch(() => null);
  if (!execution) return await replay() ?? json({ error: 'A current price is unavailable or the market is closed.' }, 503);
  const { account } = await loadPractice(db, owner);
  if (account.revision !== order.revision) return await replay() ?? json({ account, error: 'Your account changed. Review the order again.' }, 409);
  const proposed = applyPracticeTrade(account, order, execution);
  if (!proposed) return json({ error: 'Check the amount, available cash, and holdings.' }, 422);
  if (input.stage === 'review') return json({ estimate: proposed.receipt });
  if (!priceWithinTolerance(input.price, execution.priceUsd)) {
    return json({ estimate: proposed.receipt, error: 'The price changed. Review the updated estimate.' }, 409);
  }
  const result = await savePracticeTrade(db, owner, order, execution,
    () => Date.now() < execution.expiresAt && tradingEnabled(kind));
  return json(result.status === 200 ? result : { ...result, error: 'The order needs a fresh review.' }, result.status);
}
