import TradeTicket from '../../trade-ticket.jsx';
import { stockInstrument } from '../../../../lib/practice-instruments.mjs';
import { tradingEnabled } from '../../../../lib/practice-pricing.mjs';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStockDirectory, getStockPrices, stockDemo } from '../../../../lib/stock-directory.mjs';
import { previewPrices } from '../../../../lib/preview-stock-prices.mjs';
import { stockSymbol } from '../../../../lib/stocks.mjs';
import PriceHistory from './price-history.jsx';
import { getStockResearch } from '../../../../lib/stock-research.mjs';

const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export async function generateMetadata({ params }) {
  const { symbol } = await params;
  return { title: stockSymbol.test(symbol.toUpperCase()) ? symbol.toUpperCase() + ' | Trading Lab' : 'Stocks | Trading Lab' };
}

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
    <table aria-labelledby="daily-closes-heading">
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

const millions = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function ResearchSection({ section, stock, research }) {
  const { data, cik } = research ?? {};
  const secUrl = cik && 'https://www.sec.gov/edgar/browse/?CIK=' + cik;
  if (section === 'financials') {
    if (!data?.rows.length) return <p>Annual financial statements are unavailable for this listing.</p>;
    return <>
      <div className="stock-history-table"><table>
        <caption>Annual financial statements · USD in millions</caption>
        <thead><tr><th scope="col">Fiscal year ended</th>
          {data.periods.map(period => <th scope="col" key={period}>{period}</th>)}
        </tr></thead>
        <tbody>{data.rows.map(({ label, values }) =>
          <tr key={label}><th scope="row">{label}</th>
            {values.map((value, index) => <td key={data.periods[index]}>{value === null ? '—' : millions.format(value / 1_000_000)}</td>)}
          </tr>
        )}</tbody>
      </table></div>
      {secUrl && <p>Source <a href={secUrl}>SEC EDGAR filings</a></p>}
    </>;
  }
  if (section === 'forecast') {
    if (!data) return <p>Analyst forecasts are unavailable for this listing.</p>;
    const metrics = [
      ['Analyst consensus', data.consensus], ['Analysts surveyed', data.analysts],
      ['Average price target', price.format(data.average)], ['Low target', price.format(data.low)],
      ['High target', price.format(data.high)]
    ];
    return <>
      <p>Analyst estimates recorded on {data.captured}.</p>
      <dl className="stock-facts">
        {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <p>Source <a href={data.source}>S&amp;P Global consensus via Stock Analysis</a></p>
    </>;
  }
  return <>
    <dl className="stock-facts">
      <div><dt>Company</dt><dd>{stock.name}</dd></div>
      <div><dt>Ticker</dt><dd>{stock.symbol}</dd></div>
      {stock.exchange && <div><dt>Exchange</dt><dd>{stock.exchange}</dd></div>}
      {data?.industry && <div><dt>SEC industry</dt><dd>{data.industry}</dd></div>}
      {data?.location && <div><dt>Business address</dt><dd>{data.location}</dd></div>}
      {data?.fiscalYearEnd && <div><dt>Fiscal year end (MM/DD)</dt><dd>{data.fiscalYearEnd}</dd></div>}
      {data?.website && <div><dt>Website</dt><dd><a href={data.website}>Company site</a></dd></div>}
    </dl>
    {secUrl && <p>Source <a href={secUrl}>SEC EDGAR company record</a></p>}
  </>;
}

function PriceSections({ stock, prices }) {
  if (!prices?.length) return (
    <section className="practice-card" id="history" aria-labelledby="history-heading">
      <h2 id="history-heading">Price history</h2>
      <p>{prices ? 'No recent closing prices are available for this listing.' : 'Price history is temporarily unavailable.'}</p>
    </section>
  );

  const snapshotSource = stockDemo() ? previewPrices[stock.symbol]?.source : undefined;
  return <>
    <div className="stock-price-grid" id="history">
      <section className="practice-card" id="chart" aria-labelledby="price-chart-heading">
        <h2 id="price-chart-heading">Price chart</h2>
        <PriceHistory prices={prices} snapshotSource={snapshotSource} />
      </section>
      <section className="practice-card" id="statistics" aria-labelledby="price-statistics-heading">
        <h2 id="price-statistics-heading">Price statistics</h2>
        <PriceStatistics prices={prices} />
      </section>
    </div>
    <section className="practice-card" id="daily-closes" aria-labelledby="daily-closes-heading">
      <h2 id="daily-closes-heading">Daily closing prices</h2>
      <HistoricalPrices prices={prices} />
    </section>
  </>;
}

async function loadPrices(ticker) {
  try {
    return await getStockPrices(ticker);
  } catch {
    return null;
  }
}

export default async function Stock({ params }) {
  const ticker = (await params).symbol.toUpperCase();
  if (!stockSymbol.test(ticker)) notFound();
  let directory;
  try {
    directory = await getStockDirectory();
  } catch {
    return <section className="practice-card">
      <h1>{ticker}</h1><p>Stock details are temporarily unavailable.</p><Link href="/stocks">Back to markets</Link>
    </section>;
  }
  const stock = directory.find(item => item.symbol === ticker);
  if (!stock) notFound();

  const [prices, financials, forecast, profile] = await Promise.all([
    loadPrices(ticker),
    getStockResearch(ticker, 'financials'),
    getStockResearch(ticker, 'forecast'),
    getStockResearch(ticker, 'profile')
  ]);

  return <>
    <div className="practice-title">
      <Link href="/stocks">Back to markets</Link>
      <h1>{stock.name}</h1>
      <p>{stock.symbol}{stock.exchange ? ' · ' + stock.exchange : ''}</p>
    </div>
    <div className="practice-stack stock-detail">
      <TradeTicket instrument={stockInstrument(stock)} demoPrice={prices?.at(-1)?.close}
        enabled={stockDemo() ? Boolean(prices?.length) : tradingEnabled('stock')} />
      <PriceSections stock={stock} prices={prices} />
      <section className="practice-card" id="profile" aria-labelledby="profile-heading">
        <h2 id="profile-heading">Company profile</h2>
        <ResearchSection section="profile" stock={stock} research={profile} />
      </section>
      <section className="practice-card" id="financials" aria-labelledby="financials-heading">
        <h2 id="financials-heading">Financials</h2>
        <ResearchSection section="financials" stock={stock} research={financials} />
      </section>
      <section className="practice-card" id="forecast" aria-labelledby="forecast-heading">
        <h2 id="forecast-heading">Analyst forecast</h2>
        <ResearchSection section="forecast" stock={stock} research={forecast} />
      </section>
    </div>
  </>;
}
