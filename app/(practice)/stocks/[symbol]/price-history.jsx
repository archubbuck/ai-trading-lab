'use client';

import { useState } from 'react';

const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export default function PriceHistory({ prices, snapshotSource, source, valueLabel = 'at close' }) {
  const [sessions, setSessions] = useState(0);
  const visible = sessions ? prices.slice(-sessions) : prices;
  const first = visible[0];
  const latest = visible.at(-1);
  const low = Math.min(...visible.map(point => point.close));
  const range = Math.max(...visible.map(point => point.close)) - low || 1;
  const points = visible.map(({ close }, index) => {
    const x = 8 + 464 * index / (visible.length - 1 || 1);
    const y = 106 - (close - low) / range * 90;
    return x + ',' + y;
  }).join(' ');
  return <>
    <p><strong>{price.format(latest.close)}</strong> {valueLabel} on {latest.date}</p>
    {prices.length > 5 && <div className="stock-chart-ranges" aria-label="Chart range" role="group">
      {[['5 sessions', 5], ['All sessions', 0]].map(([label, count]) => (
        <button className="practice-secondary" key={count} type="button" aria-pressed={sessions === count}
          onClick={() => setSessions(count)}>{label}</button>
      ))}
    </div>}
    {visible.length > 1 && <>
      <svg className="practice-chart" role="img" aria-label={'Price history from ' + price.format(first.close) + ' to ' + price.format(latest.close)} viewBox="0 0 480 120">
        <polyline points={points} />
      </svg>
      <div className="practice-chart-labels"><span>{first.date}</span><span>{latest.date}</span></div>
    </>}
    <p>{snapshotSource
      ? <><a href={snapshotSource}>Stock Analysis</a> historical closing prices, recorded for this preview.</>
      : source ?? 'Historical closing prices from Alpaca’s IEX feed.'}</p>
  </>;
}
