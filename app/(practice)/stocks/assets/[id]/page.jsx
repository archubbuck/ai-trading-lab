import Link from 'next/link';
import { notFound } from 'next/navigation';
import { unstable_cache } from 'next/cache';
import { runtimeDb } from '../../../../../lib/db.mjs';
import { additionalInstruments, assetLabels, fixtureHistory, instrumentSlug } from '../../../../../lib/practice-instruments.mjs';
import { cryptoHistory, propertyMarks, tradingEnabled } from '../../../../../lib/practice-pricing.mjs';
import { stockDemo } from '../../../../../lib/stock-directory.mjs';
import PriceHistory from '../../[symbol]/price-history.jsx';
import TradeTicket from '../../../trade-ticket.jsx';

export const dynamic = 'force-dynamic';
const cachedCryptoHistory = unstable_cache(
  async id => cryptoHistory(runtimeDb(), additionalInstruments.find(item => item.id === id)),
  ['practice-crypto-history'], { revalidate: 1800 }
);
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function Observations({ prices }) {
  return <ul className="practice-rows">{prices.slice().reverse().map(({ date, close }, index) =>
    <li key={date + ':' + index}><span>{date}</span><strong>{dollars.format(close)}</strong></li>
  )}</ul>;
}

export default async function InstrumentPage({ params }) {
  const { id } = await params;
  const instrument = additionalInstruments.find(item => instrumentSlug(item.id) === id);
  if (!instrument) notFound();
  const demo = stockDemo();
  const property = instrument.kind === 'property';
  let prices = [];
  let latest;
  if (demo) {
    prices = fixtureHistory(instrument);
  } else if (property) {
    const rows = await propertyMarks(runtimeDb(), instrument).catch(() => []);
    latest = rows[0];
    prices = rows.slice().reverse().map(row => ({ date: row.observedAt.slice(0, 10), close: row.price }));
  } else {
    prices = await cachedCryptoHistory(instrument.id).catch(() => []);
  }

  return <>
    <div className="practice-title">
      <Link href="/stocks">Back to markets</Link>
      <h1>{instrument.name}</h1>
      <p>{assetLabels[instrument.kind]}{instrument.symbol && ' · ' + instrument.symbol}</p>
    </div>
    <div className="practice-stack stock-detail">
      <TradeTicket instrument={instrument} demoPrice={instrument.example} enabled={demo || tradingEnabled(instrument.kind)} />
      <section className="practice-card">
        <h2>{property ? 'Valuation history' : 'Price chart'}</h2>
        {prices.length ? <PriceHistory prices={prices}
          valueLabel={property ? 'estimated' : 'at UTC close'}
          source={demo ? 'Dated demo data' : property ? 'RentCast estimate · date retrieved' : 'Alpaca US crypto · UTC daily bars'} />
          : <p>Price history is unavailable.</p>}
        {latest && Date.now() - Date.parse(latest.observedAt) > 259_200_000 && <p>Stale estimate. Order entry is paused until it refreshes.</p>}
      </section>
      <section className="practice-card">
        <h2>{property ? 'Valuation observations' : 'Historical prices'}</h2>
        {prices.length ? <Observations prices={prices} /> : <p>No observations available.</p>}
      </section>
      {property && <>
        <section className="practice-card">
          <h2>Recorded sales</h2>
          {latest?.sales.length ? <Observations prices={latest.sales} /> : <p>No recorded sales available.</p>}
        </section>
        <section className="practice-card">
          <h2>Comparable properties</h2>
          {latest?.comparables.length ? <ul className="practice-rows">{latest.comparables.map(item =>
            <li key={item.address}><span>{item.address}</span><strong>{dollars.format(item.price)}</strong></li>
          )}</ul> : <p>No comparable properties available.</p>}
        </section>
      </>}
    </div>
  </>;
}
