import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStockDirectory, getStockPrices, stockDemo } from '../../../../lib/stock-directory.mjs';
import { previewPrices } from '../../../../lib/preview-stock-prices.mjs';
import { stockSymbol } from '../../../../lib/stocks.mjs';

const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export async function generateMetadata({ params }) {
  const { symbol } = await params;
  return { title: stockSymbol.test(symbol.toUpperCase()) ? symbol.toUpperCase() + ' | Trading Lab' : 'Stocks | Trading Lab' };
}

function PriceHistory({ prices, snapshotSource }) {
  const first = prices[0];
  const latest = prices.at(-1);
  const low = Math.min(...prices.map(point => point.close));
  const range = Math.max(...prices.map(point => point.close)) - low || 1;
  const points = prices.map(({ close }, index) => {
    const x = 8 + 464 * index / (prices.length - 1 || 1);
    const y = 106 - (close - low) / range * 90;
    return x + ',' + y;
  }).join(' ');
  return <>
    <p><strong>{price.format(latest.close)}</strong> at close on {latest.date}</p>
    {prices.length > 1 && <>
      <svg className="practice-chart" role="img" aria-label={'Price history from ' + price.format(first.close) + ' to ' + price.format(latest.close)} viewBox="0 0 480 120">
        <polyline points={points} />
      </svg>
      <div className="practice-chart-labels"><span>{first.date}</span><span>{latest.date}</span></div>
    </>}
    <p>{snapshotSource
      ? <><a href={snapshotSource}>Stock Analysis</a> historical closing prices, recorded for this preview.</>
      : 'Historical closing prices from Alpaca’s IEX feed.'}</p>
  </>;
}

export default async function Stock({ params }) {
  const ticker = (await params).symbol.toUpperCase();
  if (!stockSymbol.test(ticker)) notFound();
  let directory;
  try {
    directory = await getStockDirectory();
  } catch {
    return <section className="practice-card">
      <h1>{ticker}</h1><p>Stock details are temporarily unavailable.</p><Link href="/stocks">Back to stock search</Link>
    </section>;
  }
  const stock = directory.find(item => item.symbol === ticker);
  if (!stock) notFound();

  let prices;
  try {
    prices = await getStockPrices(ticker);
  } catch {
    prices = null;
  }
  return <>
    <div className="practice-title">
      <Link href="/stocks">Back to stock search</Link>
      <h1>{stock.name}</h1>
      <p>{stock.symbol}{stock.exchange ? ' · ' + stock.exchange : ''}</p>
    </div>
    <section className="practice-card">
      <h2>Recent price history</h2>
      {prices?.length ? <PriceHistory prices={prices} snapshotSource={stockDemo() ? previewPrices[ticker]?.source : undefined} /> : <p>{stockDemo()
        ? 'Historical prices are unavailable in the preview.'
        : prices ? 'No recent closing prices are available from IEX.' : 'Price history is temporarily unavailable.'}</p>}
    </section>
  </>;
}
