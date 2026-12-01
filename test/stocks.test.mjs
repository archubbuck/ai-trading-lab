import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeStocks, searchStocks, stockPrices } from '../lib/stocks.mjs';

test('stock search matches company names and ranks exact ticker and share class matches first', () => {
  const listing = (symbol, name, status = 'active', kind = 'us_equity') => ({ symbol, name, status, class: kind, exchange: 'NYSE' });
  const symbols = rows => rows.map(row => row.symbol);
  const stocks = normalizeStocks([
    listing('APLE', 'Apple Hospitality'), listing('AAPL', 'Apple Inc.'),
    listing('BRK.B', 'Berkshire Hathaway Class B'), listing('BRK.A', 'Berkshire Hathaway Class A'),
    listing('OLD', 'Old Listing', 'inactive'), listing('BTC', 'Bitcoin', 'active', 'crypto')
  ]);
  assert.deepEqual(symbols(searchStocks(stocks, '  aapl ')), ['AAPL']);
  assert.deepEqual(symbols(searchStocks(stocks, 'apple')), ['AAPL', 'APLE']);
  assert.deepEqual(symbols(searchStocks(stocks, 'hathaway berkshire')), ['BRK.A', 'BRK.B']);
  assert.deepEqual(symbols(searchStocks(stocks, 'brk-b')), ['BRK.B']);
  assert.deepEqual(searchStocks(stocks, 'OLD'), []);
  assert.deepEqual(searchStocks(stocks, '.'), []);
});

test('price history keeps valid prices in chronological order', () => {
  assert.deepEqual(stockPrices([
    { t: '2026-11-30T05:00:00Z', c: 105 },
    { t: '2026-11-27T05:00:00Z', c: 98 },
    { t: 'invalid', c: 80 }, { t: '2026-11-29T05:00:00Z', c: -1 }
  ]), [{ date: '2026-11-27', close: 98 }, { date: '2026-11-30', close: 105 }]);
});
