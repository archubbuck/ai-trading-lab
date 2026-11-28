'use client';

import { useEffect, useState } from 'react';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

async function request(path = '', init) {
  const response = await fetch('/api/market-watch' + path, { cache: 'no-store', ...init });
  const data = await response.json();
  if (!response.ok) throw Error(response.status === 403 ? 'Sign in to use your private watchlist.' : data.error);
  return data;
}

function History({ series }) {
  if (series.length < 2) return null;
  const low = Math.min(...series.map(point => point.close));
  const high = Math.max(...series.map(point => point.close));
  const first = Date.parse(series[0].date);
  const last = Date.parse(series.at(-1).date);
  const points = series.map(({ date, close }) => {
    const x = 8 + (Date.parse(date) - first) / (last - first) * 384;
    const y = high > low ? 92 - (close - low) / (high - low) * 84 : 50;
    return x + ',' + y;
  }).join(' ');
  return <figure style={{ margin: '1rem 0' }}>
    <svg viewBox="0 0 400 100" width="100%" style={{ maxWidth: 620, display: 'block' }}
      role="img" aria-label={`Historical daily closes from ${series[0].date} through ${series.at(-1).date}. Range ${dollars.format(low)} to ${dollars.format(high)}.`}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
    <figcaption>{series[0].date} to {series.at(-1).date} · {dollars.format(low)}–{dollars.format(high)}</figcaption>
  </figure>;
}

export default function PersonalWatch() {
  const [symbols, setSymbols] = useState([]);
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request('', { signal: controller.signal }).then(data => setSymbols(data.symbols)).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, []);

  async function search(symbol) {
    setBusy(true);
    setError('');
    setDetail(null);
    try {
      setQuery(symbol);
      setDetail(await request('?symbol=' + encodeURIComponent(symbol)));
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  async function change(action, symbol) {
    setBusy(true);
    setError('');
    try {
      const result = await request('', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, symbol })
      });
      setSymbols(result.symbols);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  return <section className="panel">
    <h2>My market watch</h2>
    <form onSubmit={event => { event.preventDefault(); search(query.trim().toUpperCase()); }}>
      <label>Ticker <input value={query} onChange={event => setQuery(event.target.value)} required maxLength={10} /></label>{' '}
      <button disabled={busy}>Find ticker</button>
    </form>
    <ul>{symbols.map(symbol => <li key={symbol}>
      <button disabled={busy} onClick={() => search(symbol)}>{symbol}</button>{' '}
      <button disabled={busy} onClick={() => change('remove', symbol)} aria-label={'Remove ' + symbol}>Remove</button>
    </li>)}</ul>
    {busy && <p role="status">Loading market data…</p>}
    {error && <p role="alert">{error}</p>}
    {detail && <section aria-label={detail.symbol + ' market data'}>
      <h3>{detail.symbol} · {detail.exchange}</h3>
      <p>{detail.latest ? dollars.format(detail.latest.close) + ' at ' + new Date(detail.latest.asOf).toLocaleString() : 'No daily close available'}
        {' · Alpaca IEX · split-adjusted · '}{detail.priceStatus === 'stale' ? 'Stale daily close' : 'Historical daily data'}</p>
      <p>{detail.coverage.observed} of {detail.coverage.expected} completed sessions covered
        {detail.coverage.missing.length > 0 && ' · Missing ' + detail.coverage.missing.join(', ')}</p>
      <History series={detail.series} />
      {!symbols.includes(detail.symbol) && <button disabled={busy} onClick={() => change('add', detail.symbol)}>Add to my watchlist</button>}
    </section>}
  </section>;
}
