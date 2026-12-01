'use client';

import { useState } from 'react';
import { usePractice } from './practice-client.jsx';
import { money } from '../../lib/practice.mjs';
import { quantityLabel } from '../../lib/practice-instruments.mjs';

function enteredUnits(input, decimals) {
  if (!/^\d{1,12}(\.\d+)?$/.test(input)) return null;
  const [whole, fraction = ''] = input.split('.');
  if (fraction.length > decimals) return null;
  return BigInt(whole + fraction.padEnd(decimals, '0'));
}

export default function TradeTicket({ instrument, demoPrice, enabled }) {
  const { account, ready, orderTrade } = usePractice();
  const [side, setSide] = useState('buy');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState(null);
  const [message, setMessage] = useState('');
  const held = account.positions?.find(item => item.instrumentId === instrument.id)?.quantityAtoms;
  const position = Boolean(held);
  const property = instrument.kind === 'property';

  async function submit(event, sellAll = false) {
    event.preventDefault();
    if (pending || !ready) return;
    const quantity = sellAll ? null : enteredUnits(amount, side === 'buy' ? 2 : property ? 6 : 8);
    if (!review && !sellAll && (!quantity || (side === 'buy' && quantity > BigInt(Number.MAX_SAFE_INTEGER)))) {
      setMessage('Enter a valid amount.');
      return;
    }
    const order = review?.order ?? {
      id: crypto.randomUUID(), instrumentId: instrument.id, revision: account.revision, side,
      ...(side === 'buy' ? { budgetCents: Number(quantity) } : sellAll ? { sellAll: true } : { quantityAtoms: String(quantity) })
    };
    setPending(true);
    setMessage('');
    try {
      const result = await orderTrade({
        order, stage: review ? 'confirm' : 'review', price: review?.estimate.priceUsd
      }, instrument, demoPrice);
      if (result.estimate) setReview({ order, estimate: result.estimate });
      else if (result.receipt) {
        setReview(null);
        setAmount('');
        setMessage('Trade filled for ' + money(result.receipt.totalCents) + '.');
      } else if (result.account && result.account.revision !== order.revision) setReview(null);
      if (result.error) setMessage(result.error);
    } catch {
      setMessage('Could not confirm the trade. Try the same order again.');
    } finally {
      setPending(false);
    }
  }

  return <section className="practice-card">
    <h2>Trade</h2>
    <p>{money(account.cash)} available{position && ' · ' + quantityLabel(instrument.id, held) + ' held'}</p>
    {!enabled ? <p>Order entry is paused.</p> : <form onSubmit={event => submit(event)} className="practice-stack">
      <label>Action <select value={side} disabled={pending || Boolean(review)} onChange={event => { setSide(event.target.value); setAmount(''); setMessage(''); }}>
        <option value="buy">Buy</option><option value="sell" disabled={!position}>Sell</option>
      </select></label>
      {review ? <>
        <p>{quantityLabel(instrument.id, review.estimate.quantityAtoms)} for {money(review.estimate.totalCents)} at ${Number(review.estimate.priceUsd).toLocaleString('en-US', { maximumFractionDigits: 8 })} per unit.</p>
        <p>{review.estimate.source} · {new Date(review.estimate.observedAt).toLocaleString()} · 0.5% price tolerance</p>
      </> : <label>{side === 'buy' ? 'Maximum spend (USD)' : property ? 'Interest to sell (%)' : 'Quantity to sell'}
        <input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} />
      </label>}
      <div className="practice-actions">
        <button type="submit" disabled={!ready || pending}>{review ? 'Confirm trade' : 'Review order'}</button>
        {!review && side === 'sell' && position && <button type="button" disabled={pending} onClick={event => submit(event, true)}>Sell all</button>}
        {review && <button type="button" className="practice-secondary" disabled={pending} onClick={() => { setReview(null); setMessage(''); }}>Edit order</button>}
      </div>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
