import { unstable_cache } from 'next/cache';
import { cache } from 'react';
import { localDemo } from '../../../lib/access.mjs';
import { alpacaAssetCatalog, alpacaStockCloses } from '../../../lib/alpaca.mjs';
import { normalizeStockCatalog, normalizeStockCloses } from '../../../lib/stock-catalog.mjs';

const examples = [
  { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
  { symbol: 'AMZN', name: 'Amazon.com, Inc.', exchange: 'NASDAQ' },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', exchange: 'NYSE' },
  { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', exchange: 'NASDAQ' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', exchange: 'NASDAQ' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'NASDAQ' }
];

const cachedCatalog = unstable_cache(
  async () => normalizeStockCatalog(await alpacaAssetCatalog()),
  ['stock-catalog-v1'],
  { revalidate: 21600 }
);

const cachedCloses = unstable_cache(
  async (symbol, today) => normalizeStockCloses(await alpacaStockCloses(symbol, today), symbol, today),
  ['stock-recent-closes-v1'],
  { revalidate: 21600 }
);

export const catalog = cache(async function catalog() {
  const sample = localDemo() || process.env.VERCEL_ENV === 'preview';
  return { stocks: sample ? examples : await cachedCatalog(), sample };
});

export function recentCloses(symbol) {
  return cachedCloses(symbol, new Date().toISOString().slice(0, 10));
}
