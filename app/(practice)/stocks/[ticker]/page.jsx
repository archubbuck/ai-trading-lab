import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Suspense } from 'react';
import { findStock } from '../../../../lib/stock-catalog.mjs';
import { catalog, recentCloses } from '../data.js';
import '../stocks.css';

export const metadata = { title: 'Stock details | Trading Lab' };
const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

async function ClosingPrices({ symbol }) {
  let closes;
  try {
    closes = await recentCloses(symbol);
  } catch {
    closes = null;
  }
  return (
    <section className="practice-card">
      <h2>Recent closing prices</h2>
      {!closes ? <p>Price history is temporarily unavailable.</p>
        : closes.length ? <>
          <p>The closing price is the price at the end of a trading session. These are historical prices from Alpaca’s IEX feed, adjusted for stock splits.</p>
          <dl className="stock-facts">{closes.map(([day, close]) =>
            <div key={day}><dt>{date.format(new Date(day))}</dt><dd>{price.format(close)}</dd></div>
          )}</dl>
        </> : <p>The IEX feed has no recent closing prices for this stock.</p>}
    </section>
  );
}

export default async function StockDetails({ params }) {
  const { ticker } = await params;
  let directory;
  try {
    directory = await catalog();
  } catch {
    return <div className="stocks">
      <Link href="/stocks">Back to Stocks</Link>
      <section className="practice-card"><h1>Stock details are unavailable</h1><p>Try again in a moment.</p></section>
    </div>;
  }
  const stock = findStock(directory.stocks, ticker);
  if (!stock) notFound();
  if (ticker !== stock.symbol) redirect('/stocks/' + encodeURIComponent(stock.symbol));
  return (
    <div className="stocks">
      <Link href="/stocks">Back to Stocks</Link>
      <section className="practice-card">
        <p className="practice-kicker">{stock.symbol}</p>
        <h1>{stock.name}</h1>
        <dl className="stock-facts">
          <div><dt>Ticker</dt><dd>{stock.symbol}</dd></div>
          <div><dt>Exchange</dt><dd>{stock.exchange}</dd></div>
        </dl>
        <p>A ticker is the short code used to identify a stock. Its exchange is the market where it is listed.</p>
      </section>
      {directory.sample ? <section className="practice-card"><h2>Recent closing prices</h2><p>Price history is available in the hosted stock directory.</p></section>
        : <Suspense fallback={<p role="status">Loading recent closing prices…</p>}><ClosingPrices symbol={stock.symbol} /></Suspense>}
    </div>
  );
}
