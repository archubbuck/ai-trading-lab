import Link from 'next/link';
import { getStockDirectory, stockDemo } from '../../../lib/stock-directory.mjs';
import { additionalInstruments, assetLabels, instrumentUrl, stockInstrument } from '../../../lib/practice-instruments.mjs';
import { searchStocks } from '../../../lib/stocks.mjs';

export const metadata = { title: 'Markets | Trading Lab' };
const pageSize = 24;
const stocksUrl = (q, page, type) => '/stocks?' + new URLSearchParams({ q, page: String(page), type });

export default async function Stocks({ searchParams }) {
  const params = await searchParams;
  const query = typeof params.q === 'string' ? params.q.slice(0, 100).trim() : '';
  const type = Object.hasOwn(assetLabels, params.type) ? params.type : 'all';
  const tokens = query.toLowerCase().replace(/[^a-z0-9/]+/g, ' ').trim().split(/ +/);
  const extra = additionalInstruments.filter(item => {
    const label = [item.name, item.symbol, item.aliases].join(' ').toLowerCase().replace(/[^a-z0-9/]+/g, ' ');
    return (type === 'all' || type === item.kind) && tokens.every(token => label.includes(token));
  });
  let stocks = [];
  let unavailable = false;
  if (type === 'all' || type === 'stock') {
    try {
      stocks = searchStocks(await getStockDirectory(), query).map(stockInstrument);
    } catch {
      unavailable = true;
    }
  }
  const results = [...extra, ...stocks];
  const pages = Math.max(1, Math.ceil((results?.length ?? 0) / pageSize));
  const requested = Number(params.page);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(pages, requested)) : 1;
  const visible = results?.slice((page - 1) * pageSize, page * pageSize);

  return (
    <>
      <div className="practice-title">
        <h1>Markets</h1>
        <p>Search by name, ticker, crypto pair, or property address.</p>
      </div>
      <section className="practice-card">
        <form action="/stocks" role="search" className="stock-search">
          <label htmlFor="stock-query">Search instruments</label>
          <input id="stock-query" name="q" type="search" defaultValue={query} maxLength={100} autoComplete="off" />
          <label htmlFor="asset-type">Asset type</label>
          <select id="asset-type" name="type" defaultValue={type}>
            <option value="all">All assets</option>
            {Object.entries(assetLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <button type="submit">Search</button>
        </form>
        {stockDemo() && <p>Preview uses example listings.</p>}
        {unavailable && <p role="status">Stock search is temporarily unavailable.</p>}
        {visible.length === 0 ? <p role="status">No instruments matched your search.</p>
          : <>
            <p>{results.length.toLocaleString('en-US')} {results.length === 1 ? 'listing' : 'listings'}</p>
            <ul className="practice-rows stock-results">
              {visible.map(({ id, kind, symbol, name, exchange }) => (
                <li key={id}>
                  <Link href={instrumentUrl(id)} prefetch={false}>
                    <strong>{symbol}</strong> <span>{name}</span><small>{assetLabels[kind]}{exchange && ' · ' + exchange}</small>
                  </Link>
                </li>
              ))}
            </ul>
            {pages > 1 && <nav className="practice-actions" aria-label="Market results pages">
              {page > 1 && <Link className="practice-button practice-secondary" href={stocksUrl(query, page - 1, type)}>Previous</Link>}
              <span>Page {page} of {pages}</span>
              {page < pages && <Link className="practice-button practice-secondary" href={stocksUrl(query, page + 1, type)}>Next</Link>}
            </nav>}
          </>}
      </section>
    </>
  );
}
