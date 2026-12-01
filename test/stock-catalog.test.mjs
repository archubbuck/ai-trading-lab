import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStock, normalizeStockCatalog, normalizeStockCloses, searchStocks } from '../lib/stock-catalog.mjs';

const stock = (symbol, name, options = {}) => ({ symbol, name, exchange: 'NASDAQ', class: 'us_equity', status: 'active', ...options });
const catalog = normalizeStockCatalog([
  stock('AAPL', 'Apple Inc.'),
  stock('APLE', 'Apple Hospitality REIT, Inc.'),
  stock('BRK.B', 'Berkshire Hathaway Inc. Class B'),
  stock('GOOGL', 'Alphabet Inc. Class A'),
  stock('GOOG', 'Alphabet Inc. Class C'),
  stock('OLD', 'Old company', { status: 'inactive' }),
  stock('BTCUSD', 'Bitcoin', { class: 'crypto' })
]);

test('search ranks exact tickers and finds stock names regardless of case or punctuation', () => {
  assert.equal(searchStocks(catalog, 'aApL').matches[0].symbol, 'AAPL');
  assert.deepEqual(searchStocks(catalog, 'APPLE inc').matches.map(result => result.symbol), ['AAPL', 'APLE']);
  assert.equal(searchStocks(catalog, 'Alphabet Class A').matches[0].symbol, 'GOOGL');
  assert.equal(searchStocks(catalog, 'alphabet', 1).total, 2);
  assert.equal(searchStocks(catalog, 'BTCUSD').total, 0);
});

test('ticker details accept canonical and unambiguous alternate ticker spellings', () => {
  assert.equal(findStock(catalog, 'brk-b').symbol, 'BRK.B');
  assert.equal(findStock(catalog, 'AAPL').name, 'Apple Inc.');
  assert.equal(findStock(catalog, 'OLD'), null);
  assert.equal(findStock(catalog, '../AAPL'), null);
});

test('recent prices exclude the current day and invalid values', () => {
  assert.deepEqual(normalizeStockCloses({ symbol: 'AAPL', bars: [
    { t: '2026-01-06T05:00:00Z', c: 120 },
    { t: '2026-01-05T05:00:00Z', c: 119 },
    { t: '2026-01-02T05:00:00Z', c: -1 }
  ] }, 'AAPL', '2026-01-06'), [['2026-01-05', 119]]);
  assert.deepEqual(normalizeStockCloses({ symbol: 'AAPL', bars: null }, 'AAPL', '2026-01-06'), []);
});
