import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStockDirectory, getStockPrices, stockDemo } from '../../../../lib/stock-directory.mjs';
import { previewPrices } from '../../../../lib/preview-stock-prices.mjs';
import { stockSymbol } from '../../../../lib/stocks.mjs';
import PriceHistory from './price-history.jsx';

const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export async function generateMetadata({ params }) {
  const { symbol } = await params;
  return { title: stockSymbol.test(symbol.toUpperCase()) ? symbol.toUpperCase() + ' | Trading Lab' : 'Stocks | Trading Lab' };
}

const tabs = [
  ['overview', 'Overview'], ['financials', 'Financials'], ['forecast', 'Forecast'],
  ['statistics', 'Statistics'], ['history', 'History'], ['profile', 'Profile'], ['chart', 'Chart']
];
const priceTabs = new Set(['overview', 'statistics', 'history', 'chart']);
const percentage = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' });

function PriceStatistics({ prices }) {
  const first = prices[0];
  const latest = prices.at(-1);
  const metrics = [
    ['Latest close', price.format(latest.close)],
    ['Highest close in this period', price.format(Math.max(...prices.map(point => point.close)))],
    ['Lowest close in this period', price.format(Math.min(...prices.map(point => point.close)))],
    ['Price change over this period', percentage.format(latest.close / first.close - 1)],
    ['Trading sessions', prices.length]
  ];
  return <>
    <p>{first.date} to {latest.date}</p>
    <dl className="stock-facts">
      {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </>;
}

function HistoricalPrices({ prices }) {
  return <div className="stock-history-table">
    <table>
      <caption>Daily closing prices</caption>
      <thead><tr><th scope="col">Trading date</th><th scope="col">Close</th><th scope="col">Change from prior close</th></tr></thead>
      <tbody>
        {prices.map(({ date, close }, index) => {
          const prior = prices[index - 1]?.close;
          return <tr key={date}><th scope="row">{date}</th><td>{price.format(close)}</td>
            <td>{prior === undefined ? '—' : percentage.format(close / prior - 1)}</td></tr>;
        }).reverse()}
      </tbody>
    </table>
  </div>;
}

function StockSection({ section, stock, prices }) {
  const source = 'https://stockanalysis.com/stocks/' + encodeURIComponent(stock.symbol.toLowerCase()) + '/';
  if (section === 'financials') return <>
    <p>Review the company’s revenue, profit, balance sheet, and cash flow.</p>
    <a href={source + 'financials/'}>View financial statements on Stock Analysis</a>
  </>;
  if (section === 'forecast') return <>
    <p>See what analysts estimate for this stock. Coverage varies by stock.</p>
    <a href={source + 'forecast/'}>View analyst forecasts on Stock Analysis</a>
  </>;
  if (section === 'profile') return <>
    <dl className="stock-facts">
      <div><dt>Company</dt><dd>{stock.name}</dd></div>
      <div><dt>Ticker</dt><dd>{stock.symbol}</dd></div>
      {stock.exchange && <div><dt>Exchange</dt><dd>{stock.exchange}</dd></div>}
    </dl>
    <a href={source + 'company/'}>View company information on Stock Analysis</a>
  </>;

  if (!prices?.length) return <p>{prices
    ? 'No recent closing prices are available for this listing.'
    : 'Price history is temporarily unavailable.'}</p>;
  const snapshotSource = stockDemo() ? previewPrices[stock.symbol]?.source : undefined;
  if (section === 'statistics') return <PriceStatistics prices={prices} />;
  return <>
    <PriceHistory key={section} prices={prices} snapshotSource={snapshotSource} interactive={section === 'chart'} />
    {section === 'history' && <HistoricalPrices prices={prices} />}
  </>;
}

export default async function Stock({ params, searchParams }) {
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

  const query = await searchParams;
  const [section, label] = tabs.find(([id]) => id === query.tab) ?? tabs[0];
  const stockPath = '/stocks/' + encodeURIComponent(ticker);
  let prices;
  if (priceTabs.has(section)) {
    try {
      prices = await getStockPrices(ticker);
    } catch {
      prices = null;
    }
  }

  return <>
    <div className="practice-title">
      <Link href="/stocks">Back to stock search</Link>
      <h1>{stock.name}</h1>
      <p>{stock.symbol}{stock.exchange ? ' · ' + stock.exchange : ''}</p>
    </div>
    <nav aria-label="Stock sections" className="stock-tabs">
      {tabs.map(([id, title]) => <Link key={id} prefetch={false}
        href={id === 'overview' ? stockPath : stockPath + '?tab=' + id}
        aria-current={id === section ? 'page' : undefined}>{title}</Link>)}
    </nav>
    <section className="practice-card" aria-labelledby="stock-section-heading">
      <h2 id="stock-section-heading">{label}</h2>
      <StockSection section={section} stock={stock} prices={prices} />
    </section>
  </>;
}
