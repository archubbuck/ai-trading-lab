'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AppShell, Button, InlineNotice } from '@accelerate/react/components';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  applyPracticeAction, comparePracticeRule, createPracticeAccount, milestones, money,
  portfolioValue, priceOf, readPracticeLog, scenarios, startingCash
} from '../../lib/practice.mjs';

import { applyPracticeTrade, practiceOrder } from '../../lib/practice-trades.mjs';
import { assetName, fixtureExecution, instrumentUrl, quantityLabel, units } from '../../lib/practice-instruments.mjs';

const legacyStorageKey = 'trading-lab.practices.v1';
const PracticeContext = createContext(null);
export const usePractice = () => useContext(PracticeContext);
const links = [
  { href: '/', label: 'Practice' },
  { href: '/my-account', label: 'My Account' },
  { href: '/lessons', label: 'Lessons' },
  { href: '/stocks', label: 'Markets' }
];

function practiceLinks(pathname) {
  return links.map(link => {
    const current = pathname === link.href ? 'page'
      : link.href === '/stocks' && pathname.startsWith('/stocks/') ? 'location' : undefined;
    return { ...link, current };
  });
}

async function requestPractice(input) {
  const response = await fetch('/api/practice', input ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  } : { cache: 'no-store' });
  const { account, fills } = await response.json();
  if (!account) throw new Error('Practice unavailable');
  return { account, fills, status: response.status };
}

async function initializePractice() {
  const { account, fills } = await requestPractice();
  if (account.revision) return { account, fills };
  let legacy;
  try {
    const raw = localStorage.getItem(legacyStorageKey);
    if (!raw) return { account, fills };
    legacy = readPracticeLog(raw, { legacy: true }).log;
  } catch {
    return { account, fills };
  }
  if (!legacy.length) return { account, fills };
  const imported = await requestPractice({ revision: 0, import: legacy });
  if (imported.status === 200) {
    try {
      localStorage.removeItem(legacyStorageKey);
    } catch {
      // The server already saved the history.
    }
  }
  return imported;
}

export function PracticeLayout({ children, offline }) {
  const router = useRouter();
  const pathname = usePathname();
  const [account, setAccount] = useState(createPracticeAccount);
  const [fills, setFills] = useState([]);
  const [ready, setReady] = useState(offline);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const initial = useRef(null);

  useEffect(() => {
    if (offline) return;
    let active = true;
    initial.current ??= initializePractice();
    initial.current.then(result => {
      if (!active) return;
      setAccount(result.account);
      setFills(result.fills ?? []);
      setReady(true);
    }, () => {
      if (active) setNotice('Could not load saved practice. Try again.');
    });
    return () => { active = false; };
  }, [offline]);

  async function act(action) {
    if (!ready || pending.current) return false;
    pending.current = true;
    try {
      if (offline) {
        const next = applyPracticeAction(account, action);
        setAccount(next);
        return next !== account;
      }
      const result = await requestPractice({ action, revision: account.revision });
      setAccount(result.account);
      const messages = {
        409: 'Practice changed in another tab. Review the updated account and try again.',
        422: 'That move is unavailable. Choose another action.'
      };
      setNotice(messages[result.status] ?? '');
      return result.status === 200;
    } catch {
      setNotice('Could not confirm that choice was saved. Try again to refresh your account.');
      return false;
    } finally {
      pending.current = false;
    }
  }

  async function orderTrade(trade, instrument, demoPrice) {
    if (!ready || pending.current) return { error: 'Wait for your account to finish updating.' };
    pending.current = true;
    try {
      let result;
      if (offline) {
        const order = practiceOrder(trade.order);
        const fill = order?.revision === account.revision && applyPracticeTrade(
          account, order, fixtureExecution(instrument, order.side, demoPrice)
        );
        result = !fill ? { account, error: 'Check the amount, available cash, and holdings.' }
          : trade.stage === 'review' ? { estimate: fill.receipt } : fill;
      } else {
        const response = await fetch('/api/practice', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: trade.order.revision, trade })
        });
        result = await response.json();
      }
      if (result.account) setAccount(result.account);
      if (result.receipt) setFills(previous => [result.receipt, ...previous.filter(fill => fill.orderId !== result.receipt.orderId)].slice(0, 30));
      return result;
    } finally {
      pending.current = false;
    }
  }

  async function begin(scenario) {
    if (await act({ type: 'start', id: scenario.id })) router.push('/');
  }

  return (
    <div className="acc-theme practice-app">
      <AppShell
        brand={<Link className="practice-brand" href="/">
          <span className="practice-logo" aria-hidden="true"><i /><i /><i /></span>
          Trading Lab
        </Link>}
        links={practiceLinks(pathname)}
        linkComponent={Link}
        account={<span className="practice-mode">Practice money</span>}
      >
        {notice && <InlineNotice className="practice-notice" tone="warning">
          {notice} {!ready && <Button variant="secondary" onClick={() => window.location.reload()}>Reload practice</Button>}
        </InlineNotice>}
        <PracticeContext.Provider value={{ account, ready, act, begin, offline, fills, orderTrade }}>
          {children}
        </PracticeContext.Provider>
      </AppShell>
    </div>
  );
}

function changeLabel(change) {
  if (change === 0) return 'No change';
  return `${change < 0 ? 'Down' : 'Up'} ${money(Math.abs(change))}`;
}

function Balance({ account, total }) {
  const cashOnly = total == null && Boolean(account.positions?.length);
  const value = total ?? (cashOnly ? account.cash : portfolioValue(account));
  const change = value - account.history[0];
  return (
    <section className="practice-balance" aria-label="Practice balance">
      <p>{cashOnly ? 'Available cash' : 'Practice balance'}</p>
      <strong>{money(value)}</strong>
      <span>{!cashOnly && changeLabel(change) + ' overall'}</span>
    </section>
  );
}

function Round({ round, account, act }) {
  const { scenario, shares, day, traded } = round;
  const [quantity, setQuantity] = useState(1);
  const guided = scenario.id === scenarios[0].id;
  const lastDay = day === scenario.prices.length - 1;
  const price = priceOf(round);
  const movement = day > 0 ? price - scenario.prices[day - 1] : 0;
  const heading = guided ? ['Buy one share', 'See what happens next', 'Sell your share'][lastDay ? 2 : shares ? 1 : 0] : scenario.title;
  const focus = useRef(null);
  const moveFocus = useRef(false);

  useEffect(() => { focus.current?.focus(); }, []);

  useEffect(() => {
    if (moveFocus.current) {
      focus.current?.focus();
      moveFocus.current = false;
    }
  }, [account.revision]);

  async function choose(type, amount = quantity) {
    moveFocus.current = true;
    if (!await act({ type, quantity: amount })) moveFocus.current = false;
  }

  return (
    <section className="practice-card practice-round" aria-labelledby="round-title">
      <p className="practice-kicker">{guided ? `Step ${lastDay ? 3 : shares ? 2 : 1} of 3` : `Day ${day + 1} of ${scenario.prices.length}`}</p>
      <h1 ref={focus} id="round-title" tabIndex={-1}>{heading}</h1>
      <p>{guided
        ? lastDay ? 'Selling turns your share back into practice cash.'
          : shares ? 'You own one share. Find out what happens when its price changes.'
            : 'A share is a small piece of a company.'
        : scenario.objective}</p>
      <div className="practice-quote">
        <div><strong>{scenario.company}</strong><span>Fictional company</span></div>
        <div><strong>{money(price)}</strong><span>{day ? `${changeLabel(movement)} today` : 'Price per share'}</span></div>
      </div>
      <p className="practice-own" aria-live="polite">You have <strong>{money(account.cash)} cash</strong> and own <strong>{shares} {shares === 1 ? 'share' : 'shares'}</strong>.</p>
      {guided ? (
        lastDay ? <button onClick={() => choose('finish')}>Sell for {money(price)}</button>
          : shares ? <button onClick={() => choose('advance')}>See the next price</button>
            : <button onClick={() => choose('buy', 1)}>Buy 1 share</button>
      ) : lastDay ? (
        <>
          <p>{shares ? `Finishing sells your remaining shares for ${money(shares * price)}.` : 'You have no shares left to sell.'}</p>
          <button onClick={() => choose('finish')}>Finish and see results</button>
        </>
      ) : (
        <>
          {!traded && <label className="practice-quantity">Number of shares
            <select value={quantity} onChange={event => setQuantity(Number(event.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => <option key={value}>{value}</option>)}
            </select>
          </label>}
          <div className="practice-actions">
            {!traded && <>
              <button onClick={() => choose('buy')} disabled={quantity * price > account.cash}>Buy for {money(quantity * price)}</button>
              {shares > 0 && <button className="practice-secondary" onClick={() => choose('sell')} disabled={quantity > shares}>Sell for {money(quantity * price)}</button>}
            </>}
            <button className={traded ? undefined : 'practice-secondary'} onClick={() => choose('advance')}>
              {traded ? 'See the next price' : 'Wait and see the next price'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function Receipt({ receipt, focusOnMount }) {
  const heading = useRef(null);
  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);
  const change = receipt.cash - receipt.openingCash;
  const guided = receipt.id === scenarios[0].id;
  const bought = receipt.trades.filter(trade => trade.type === 'buy').reduce((total, trade) => total + trade.quantity * trade.price, 0);
  const sold = receipt.trades.filter(trade => trade.type === 'sell').reduce((total, trade) => total + trade.quantity * trade.price, 0);
  return (
    <>
      <p className="practice-kicker">Practice complete</p>
      <h1 ref={heading} tabIndex={-1}>{changeLabel(change)}</h1>
      <p>{guided
        ? `You bought one share for ${money(bought)} and sold it for ${money(sold)}.`
        : `You started this round with ${money(receipt.openingCash)} and finished with ${money(receipt.cash)}.`}</p>
      <details className="practice-explain">
        <summary>Why did my balance change?</summary>
        <p>{receipt.trades.length
          ? `You spent ${money(bought)} buying shares and received ${money(sold)} when you sold them. ${change === 0 ? 'Those amounts were equal.' : `The ${money(Math.abs(change))} difference ${change < 0 ? 'came out of' : 'was added to'} your practice balance.`}`
          : 'You held cash for this round, so changes to the share price did not affect your balance.'}</p>
      </details>
    </>
  );
}

export function Practice() {
  const { account, ready, act, begin } = useContext(PracticeContext);
  const receipt = account.receipts.at(-1);
  const next = scenarios.find(scenario => !account.receipts.some(item => item.id === scenario.id));

  return (
    <div className="practice-grid">
      <div>
        {account.round ? (
          <Round key={account.round.scenario.id} round={account.round} account={account} act={act} />
        ) : (
          <section className="practice-card practice-round">
            {receipt ? (
              <>
                <Receipt key={receipt.id} receipt={receipt} focusOnMount />
                <div className="practice-actions">
                  {next ? <button disabled={!ready} onClick={() => begin(next)}>{next.id === 'practice-round' ? next.title : 'Try the next lesson'}</button>
                    : <Link className="practice-button" href="/my-account">Review my account</Link>}
                  <Link className="practice-button practice-secondary" href="/lessons">View lessons</Link>
                </div>
              </>
            ) : (
              <>
                <p className="practice-kicker">First lesson · About 2 minutes</p>
                <h1>Try your first trade</h1>
                <p>Start with {money(startingCash)} in practice money. Buy one share in a fictional company and see what happens when its price changes.</p>
                <button disabled={!ready} onClick={() => begin(scenarios[0])}>Start practice</button>
              </>
            )}
          </section>
        )}
      </div>
      <aside className="practice-aside">
        <Balance account={account} />
        <p className="practice-caption">All prices and money here are simulated.</p>
      </aside>
    </div>
  );
}

function History({ values }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  const points = values.map((value, index) => {
    const x = 8 + 464 * index / (values.length - 1 || 1);
    const y = 106 - ((value - min) / spread) * 90;
    return `${x},${y}`;
  });
  return (
    <section className="practice-card">
      <h2>Balance history</h2>
      {values.length > 1 ? <>
        <svg className="practice-chart" role="img" aria-label={`Started at ${money(values[0])}, latest balance ${money(values.at(-1))}. Lowest ${money(min)}, highest ${money(max)}.`} viewBox="0 0 480 120">
          <path d="M8 106H472" className="practice-chart-axis" />
          <polyline points={points.join(' ')} />
        </svg>
        <div className="practice-chart-labels"><span>Start {money(values[0])}</span><span>Now {money(values.at(-1))}</span></div>
      </> : <p>Your balance history will appear when a price changes the value of shares you own.</p>}
    </section>
  );
}

export function Account() {
  const { account, ready, offline, fills } = useContext(PracticeContext);
  const { round } = account;
  const positions = account.positions ?? [];
  const [marks, setMarks] = useState({});
  useEffect(() => {
    if (!positions.length || offline) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch('/api/practice?view=marks', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const received = await response.json();
        setMarks(previous => ({ ...previous, ...received }));
      } catch {
        // Keep existing marks visible if refresh fails.
      }
    }
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [account.positions, offline]);
  const markedPositions = positions.map(position => {
    const latestFill = fills.find(fill => fill.instrumentId === position.instrumentId);
    const mark = marks[position.instrumentId] ?? (latestFill && { price: latestFill.priceUsd, date: latestFill.observedAt, label: 'Last fill' });
    return { ...position, mark, value: mark && Math.round(Number(mark.price) * Number(position.quantityAtoms) * 100 / units) };
  });
  const total = markedPositions.every(position => position.mark)
    ? portfolioValue(account) + markedPositions.reduce((sum, position) => sum + position.value, 0) : null;
  const activity = [...account.activity.slice(-30), ...fills].reverse()
    .sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0)).slice(0, 30);
  const peak = Math.max(...account.history);
  return (
    <>
      <div className="practice-title"><h1>My Account</h1><p>{offline ? 'Practice in this demo lasts for this visit.' : 'Your practice progress is saved automatically.'}</p></div>
      {!ready ? <p role="status">Loading practice account…</p> : (
        <div className="practice-grid">
          <div className="practice-stack">
            <Balance account={account} total={total} />
            {total === null && <p>Some holdings do not have a valuation yet.</p>}
            {!positions.length && !fills.length && <History values={account.history} />}
            <section className="practice-card">
              <h2>Recent trades</h2>
              {activity.length ? <ul className="practice-rows">{activity.map((trade, index) => trade.orderId ?
                <li key={trade.orderId}>
                  <span>{trade.side === 'buy' ? 'Bought' : 'Sold'} {quantityLabel(trade.instrumentId, trade.quantityAtoms)} · <Link href={instrumentUrl(trade.instrumentId)}>{assetName(trade.instrumentId)}</Link>
                    <small> · {trade.source} · {new Date(trade.filledAt).toLocaleString()} · ${Number(trade.priceUsd).toLocaleString('en-US', { maximumFractionDigits: 8 })} per unit</small>
                  </span>
                  <strong>{money(trade.totalCents)}</strong>
                </li> :
                <li key={'lesson-' + index}>
                  <span>{trade.type === 'buy' ? 'Bought' : 'Sold'} {trade.quantity} {trade.quantity === 1 ? 'share' : 'shares'} of {trade.company}</span>
                  <strong>{money(trade.quantity * trade.price)}</strong>
                </li>)}</ul> : <p>Your first buy or sell will appear here.</p>}
            </section>
          </div>
          <aside className="practice-stack">
            <section className="practice-card">
              <h2>Cash and holdings</h2>
              <ul className="practice-rows">
                <li><span>Cash</span><strong>{money(account.cash)}</strong></li>
                {round?.shares > 0 && <li><span>{round.scenario.company} · {round.shares} {round.shares === 1 ? 'share' : 'shares'}</span><strong>{money(round.shares * priceOf(round))}</strong></li>}
              </ul>
              {!!markedPositions.length && <ul className="practice-rows">{markedPositions.map(({ instrumentId, quantityAtoms, mark, value }) =>
                <li key={instrumentId}><span><Link href={instrumentUrl(instrumentId)}>{assetName(instrumentId)}</Link> · {quantityLabel(instrumentId, quantityAtoms)}
                  {mark && <small> · {mark.label} · {mark.date.slice(0, 10)}</small>}</span>
                  <strong>{mark ? money(value) : 'Value unavailable'}</strong></li>)}</ul>}
              {!round?.shares && !positions.length && <p>You don’t have any holdings right now.</p>}
              <Link className="practice-button practice-secondary" href="/">{round ? 'Continue practice' : 'Go to Practice'}</Link>
            </section>
            <section className="practice-card">
              <h2>Balance milestones</h2>
              <ul className="practice-rows">
                {milestones(account.history[0]).map(value => <li key={value}><span>{money(value)}</span><strong>{peak >= value ? 'Reached' : 'Upcoming'}</strong></li>)}
              </ul>
            </section>
          </aside>
        </div>
      )}
    </>
  );
}

function RuleLesson() {
  const [show, setShow] = useState(false);
  const comparison = comparePracticeRule();
  return (
    <section className="practice-card">
      <h2>Try a trading rule</h2>
      <p>After a price rises, the rule tries to buy one share at the next price. After a drop, it sells at the next price if it owns a share.</p>
      <button className="practice-secondary" aria-expanded={show} onClick={() => setShow(value => !value)}>
        {show ? 'Hide comparison' : 'Compare with buying and holding'}
      </button>
      {show && <div aria-live="polite">
        <p>Six fictional daily prices: {comparison.prices.map(money).join(' → ')}.</p>
        <ul className="practice-rows">
          <li><span>Follow the rule</span><strong>{money(comparison.rule)}</strong></li>
          <li><span>Buy one share and hold it</span><strong>{money(comparison.hold)}</strong></li>
        </ul>
        <p>Both started with {money(comparison.prices[0])}. {comparison.trades.map(trade => `On day ${trade.day}, the rule chose to ${trade.type} at ${money(trade.price)}.`).join(' ')} The result applies to these example prices.</p>
      </div>}
    </section>
  );
}

export function Lessons() {
  const { account, ready, begin } = useContext(PracticeContext);
  const completed = account.receipts.map(receipt => receipt.id);
  return (
    <>
      <div className="practice-title"><h1>Lessons</h1><p>Learn by making one decision at a time.</p></div>
      <div className="practice-grid">
        <div className="practice-stack">
          {scenarios.map((scenario, index) => {
            const done = completed.includes(scenario.id);
            const active = account.round?.scenario.id === scenario.id;
            return <section className="practice-card practice-lesson" key={scenario.id}>
              <div><h2>{scenario.title}</h2><p>{scenario.objective}</p>{done && <span className="practice-earned">Earned · {scenario.badge}</span>}</div>
              {active && <Link href="/" className="practice-button">Continue</Link>}
              {!active && !done && <button
                disabled={!ready || Boolean(account.round) || (index > 0 && completed.length === 0)}
                onClick={() => begin(scenario)}>Start lesson</button>}
            </section>;
          })}
        </div>
        <aside className="practice-stack">
          <section className="practice-card">
            <h2>Your progress</h2>
            <p>{completed.length} of {scenarios.length} practice rounds complete</p>
            <progress value={completed.length} max={scenarios.length} aria-label="Practice rounds complete" />
            {account.round && <p>Finish your current round to start another.</p>}
            {!account.round && !completed.length && <p>Complete your first trade to unlock the other practice rounds.</p>}
          </section>
          <RuleLesson />
        </aside>
      </div>
    </>
  );
}
