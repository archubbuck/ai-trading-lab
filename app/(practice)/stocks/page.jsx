import Link from 'next/link';
import { getStockDirectory, stockDemo } from '../../../lib/stock-directory.mjs';
import { searchStocks } from '../../../lib/stocks.mjs';

export const metadata = { title: 'Stocks | Trading Lab' };
const pageSize = 24;
const stocksUrl = (q, page) => '/stocks?' + new URLSearchParams({ q, page: String(page) });

export default async function Stocks({ searchParams }) {
  const params = await searchParams;
  const query = typeof params.q === 'string' ? params.q.slice(0, 100).trim() : '';
  let results;
  try {
    results = searchStocks(await getStockDirectory(), query);
  } catch {
    results = null;
  }
  const pages = Math.max(1, Math.ceil((results?.length ?? 0) / pageSize));
  const requested = Number(params.page);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(pages, requested)) : 1;
  const visible = results?.slice((page - 1) * pageSize, page * pageSize);

  return (
    <>
      <div className="practice-title">
        <h1>Find a stock</h1>
        <p>Search by company name or ticker, like Apple or AAPL.</p>
      </div>
      <section className="practice-card">
        <form action="/stocks" role="search" className="stock-search">
          <label htmlFor="stock-query">Company name or ticker</label>
          <input id="stock-query" name="q" type="search" defaultValue={query} maxLength={100} autoComplete="off" />
          <button type="submit">Search</button>
        </form>
        {stockDemo() && <p>Preview uses example listings.</p>}
        {results === null ? <p role="status">Stock search is temporarily unavailable. <Link href={stocksUrl(query, 1)}>Try again</Link></p>
          : visible.length === 0 ? <p role="status">No stocks matched “{query}”. Try a different name or ticker.</p>
          : <>
            <p>{results.length.toLocaleString('en-US')} {results.length === 1 ? 'listing' : 'listings'}</p>
            <ul className="practice-rows stock-results">
              {visible.map(({ symbol, name, exchange }) => (
                <li key={symbol}>
                  <Link href={'/stocks/' + encodeURIComponent(symbol)} prefetch={false}>
                    <strong>{symbol}</strong> <span>{name}</span>{exchange && <small>{exchange}</small>}
                  </Link>
                </li>
              ))}
            </ul>
            {pages > 1 && <nav className="practice-actions" aria-label="Stock results pages">
              {page > 1 && <Link className="practice-button practice-secondary" href={stocksUrl(query, page - 1)}>Previous</Link>}
              <span>Page {page} of {pages}</span>
              {page < pages && <Link className="practice-button practice-secondary" href={stocksUrl(query, page + 1)}>Next</Link>}
            </nav>}
          </>}
      </section>
    </>
  );
}
