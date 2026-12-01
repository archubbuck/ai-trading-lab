import { unstable_cache } from 'next/cache';
import { localDemo } from './access.mjs';
import { alpacaStockAssets, alpacaStockPrices } from './alpaca.mjs';
import { previewPrices } from './preview-stock-prices.mjs';
import { normalizeStocks, stockPrices, stockSymbol } from './stocks.mjs';

const examples = [
  { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', exchange: 'NYSE' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', exchange: 'NASDAQ' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'NASDAQ' }
];

const loadDirectory = unstable_cache(async () => normalizeStocks(await alpacaStockAssets()), ['stock-directory-v1'], {
  revalidate: 3600
});

const loadPrices = unstable_cache(async (symbol, start, end) => stockPrices(await alpacaStockPrices(symbol, { start, end })), ['stock-prices-v1'], {
  revalidate: 1800
});

export function stockDemo() {
  return localDemo() || process.env.VERCEL_ENV === 'preview';
}

export function getStockDirectory() {
  return stockDemo() ? examples : loadDirectory();
}

export function getStockPrices(symbol) {
  if (!stockSymbol.test(symbol)) return [];
  if (stockDemo()) return previewPrices[symbol]?.closes ?? [];
  const now = new Date();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const start = new Date(Date.parse(today) - 45 * 86_400_000).toISOString().slice(0, 10);
  return loadPrices(symbol, start, today);
}
