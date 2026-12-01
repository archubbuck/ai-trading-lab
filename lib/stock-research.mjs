import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import { createHttpClient } from '@accelerate/http/client';
import { stockDemo } from './stock-directory.mjs';
import { annualFinancials, companyProfile } from './stock-fundamentals.mjs';
import { stockResearchSnapshot } from './stock-research-snapshot.mjs';

const tickerKey = symbol => symbol.replaceAll('.', '-');

async function readSec(baseUrl, url) {
  const client = createHttpClient({
    baseUrl, timeoutMs: 6500, maxResponseBytes: 16_000_000,
    fetch: (url, init) => fetch(url, { ...init, redirect: 'error', cache: 'no-store' })
  });
  const response = await client.send({
    method: 'GET', url, headers: {
      'User-Agent': 'AI Trading Lab https://github.com/archubbuck/ai-trading-lab',
      Accept: 'application/json'
    }
  });
  if (response.status !== 200 || !response.body) throw Error('SEC EDGAR data unavailable');
  return response.body;
}

const secDirectory = cache(unstable_cache(async () => {
  const index = await readSec('https://www.sec.gov', '/files/company_tickers.json');
  return Object.fromEntries(Object.values(index)
    .filter(row => typeof row?.ticker === 'string' && Number.isSafeInteger(row.cik_str) && row.cik_str > 0)
    .map(row => [tickerKey(row.ticker), String(row.cik_str).padStart(10, '0')]));
}, ['stock-sec-directory-v1'], { revalidate: 86400 }));

const secResearch = unstable_cache(async (cik, section) => {
  if (section === 'financials') {
    return annualFinancials(await readSec('https://data.sec.gov', '/api/xbrl/companyfacts/CIK' + cik + '.json'));
  }
  return companyProfile(await readSec('https://data.sec.gov', '/submissions/CIK' + cik + '.json'));
}, ['stock-sec-research-v1'], { revalidate: 86400 });

export async function getStockResearch(symbol, section) {
  const snapshot = stockResearchSnapshot[symbol];
  if (section === 'forecast') return { data: snapshot?.forecast };
  if (stockDemo()) return { data: snapshot?.[section], cik: snapshot?.cik };
  try {
    const cik = snapshot?.cik ?? (await secDirectory())[tickerKey(symbol)];
    if (!cik || !/^\d{10}$/.test(cik)) return {};
    return { data: await secResearch(cik, section), cik };
  } catch {
    return { data: snapshot?.[section], cik: snapshot?.cik };
  }
}
