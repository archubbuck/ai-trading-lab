import Link from 'next/link';
import { searchStocks } from '../../../lib/stock-catalog.mjs';
import { catalog } from './data.js';
import './stocks.css';

export const metadata = { title: 'Stocks | Trading Lab' };
const featured = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL'];

export default async function Stocks({ searchParams }) {
  const params = await searchParams;
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  let directory;
  try {
    directory = await catalog();
  } catch {
    directory = null;
  }
  const { matches, total } = !directory ? { matches: [], total: 0 }
    : query ? searchStocks(directory.stocks, query)
      : { matches: directory.stocks.filter(stock => featured.includes(stock.symbol)), total: 0 };

  return (
    <div className="stocks">
      <div className="practice-title"><h1>Stocks</h1><p>Find a stock by its ticker or company name.</p></div>
      <form action="/stocks" className="practice-card stock-search" role="search">
        <label htmlFor="stock-query">Ticker or company name</label>
        <div>
          <input id="stock-query" name="q" type="search" maxLength={120}
            defaultValue={query} placeholder="AAPL or Apple" />
          <button>Search</button>
        </div>
      </form>
      {!directory ? <section className="practice-card"><h2>Stock search is unavailable</h2><p>Try your search again in a moment.</p></section> : (
        <section className="practice-card" aria-labelledby="stock-results">
          <h2 id="stock-results">{query ? 'Search results' : 'Stocks to explore'}</h2>
          {directory.sample && <p>This preview uses a small sample stock directory.</p>}
          {query && total > 0 && <p>{total > matches.length ? `Showing ${matches.length} of ${total} matches. Refine your search to narrow the results.` : `${total} ${total === 1 ? 'match' : 'matches'}`}</p>}
          {matches.length ? <ul className="stock-results">
            {matches.map(({ symbol, name, exchange }) => (
              <li key={symbol}><Link href={'/stocks/' + encodeURIComponent(symbol)} prefetch={false}>
                <strong>{symbol}</strong><span>{name}</span><span>{exchange}</span>
              </Link></li>
            ))}
          </ul> : <p>{query ? 'No matching stocks. Try a shorter company name or check the ticker.' : 'Search by ticker or company name to get started.'}</p>}
        </section>
      )}
    </div>
  );
}
