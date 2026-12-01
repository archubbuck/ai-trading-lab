'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  applyPracticeAction, comparePracticeRule, createPracticeAccount, milestones, money,
  portfolioValue, priceOf, readPracticeLog, scenarios, startingCash
} from '../../lib/practice.mjs';

const storageKey = 'trading-lab.practices.v1';
const PracticeContext = createContext(null);
const links = [['/', 'Practice'], ['/my-account', 'My Account'], ['/lessons', 'Lessons']];

export function PracticeLayout({ children }) {
  const router = useRouter();
  const pathname = usePathname();
  const [account, setAccount] = useState(createPracticeAccount);
  const [replay, setReplay] = useState(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const temporary = useRef(false);

  useEffect(() => {
    function refresh() {
      if (temporary.current) return;
      try {
        setAccount(readPracticeLog(localStorage.getItem(storageKey)).account);
      } catch {
        temporary.current = true;
        setNotice('Saved practice is unavailable. You can practice for this visit.');
      }
    }
    function synchronize(event) {
      if (event.key === storageKey || event.key === null) refresh();
    }
    refresh();
    setReady(true);
    window.addEventListener('storage', synchronize);
    return () => window.removeEventListener('storage', synchronize);
  }, []);

  async function act(action) {
    if (!ready || pending.current) return false;
    if (replay && action.type !== 'start') {
      setReplay(current => applyPracticeAction(current, action));
      return true;
    }

    pending.current = true;
    const apply = () => {
      let saved;
      if (!temporary.current) {
        try {
          saved = readPracticeLog(localStorage.getItem(storageKey));
        } catch {
          temporary.current = true;
          setNotice('Saved practice is unavailable. You can practice for this visit.');
        }
      }
      const current = saved?.account ?? account;
      if (current.revision !== account.revision) {
        setAccount(current);
        setNotice('Practice changed in another tab. Review the updated activity before trying again.');
        return false;
      }
      const updated = applyPracticeAction(current, action);
      if (updated === current) return false;

      if (saved) {
        try {
          localStorage.setItem(storageKey, JSON.stringify([...saved.log, action]));
          setNotice('');
        } catch {
          temporary.current = true;
          setNotice('Your latest changes could not be saved. They are available for this visit.');
        }
      }
      setAccount(updated);
      return true;
    };
    try {
      return navigator.locks && !temporary.current
        ? await navigator.locks.request(storageKey, apply)
        : apply();
    } finally {
      pending.current = false;
    }
  }

  async function begin(scenario, asReplay = false) {
    if (asReplay) {
      setReplay(applyPracticeAction(createPracticeAccount({ replay: true }), { type: 'start', id: scenario.id }));
    } else {
      if (!await act({ type: 'start', id: scenario.id })) return;
      setReplay(null);
    }
    router.push('/');
  }

  return (
    <div className="practice-app">
      <a className="app-skip-link" href="#practice-content">Skip to content</a>
      <header className="practice-header">
        <div className="practice-header-inner">
          <Link className="practice-brand" href="/">
            <span className="practice-logo" aria-hidden="true"><i /><i /><i /></span>
            Trading Lab
          </Link>
          <nav aria-label="Primary">
            {links.map(([href, label]) => <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}>{label}</Link>)}
          </nav>
          <span className="practice-mode">Practice money</span>
        </div>
      </header>
      <main className="practice-main" id="practice-content" tabIndex={-1}>
        {notice && <p className="practice-notice" role="status">{notice}</p>}
        <PracticeContext.Provider value={{ account, replay, ready, act, begin, endReplay: () => setReplay(null) }}>
          {children}
        </PracticeContext.Provider>
      </main>
    </div>
  );
}

function changeLabel(change) {
  if (change === 0) return 'No change';
  return `${change < 0 ? 'Down' : 'Up'} ${money(Math.abs(change))}`;
}

function Balance({ account, replay }) {
  const value = portfolioValue(account);
  const change = value - startingCash;
  return (
    <section className="practice-balance" aria-label={replay ? 'Replay balance' : 'Practice balance'}>
      <p>{replay ? 'Replay balance' : 'Practice balance'}</p>
      <strong>{money(value)}</strong>
      <span>{changeLabel(change)} overall</span>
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
  const { account, replay, ready, act, begin, endReplay } = useContext(PracticeContext);
  const current = replay ?? account;
  const receipt = current.receipts.at(-1);
  const next = scenarios.find(scenario => !account.receipts.some(item => item.id === scenario.id));

  return (
    <div className="practice-grid">
      <div>
        {current.round ? (
          <Round key={current.round.scenario.id} round={current.round} account={current} act={act} />
        ) : (
          <section className="practice-card practice-round">
            {receipt ? (
              <>
                <Receipt key={receipt.id} receipt={receipt} focusOnMount />
                <div className="practice-actions">
                  {replay ? <button onClick={endReplay}>Back to my practice account</button>
                    : next ? <button disabled={!ready} onClick={() => begin(next)}>{next.id === 'practice-round' ? next.title : 'Try the next lesson'}</button>
                      : <Link className="practice-button" href="/lessons">Choose a lesson to replay</Link>}
                  {!replay && next && <Link className="practice-button practice-secondary" href="/lessons">View lessons</Link>}
                </div>
              </>
            ) : (
              <>
                <p className="practice-kicker">First lesson · About 2 minutes</p>
                <h1>Try your first trade</h1>
                <p>Start with $1,000 in practice money. Buy one share in a fictional company and see what happens when its price changes.</p>
                <button disabled={!ready} onClick={() => begin(scenarios[0])}>Start practice</button>
              </>
            )}
          </section>
        )}
        {replay?.round && <button className="practice-secondary practice-exit" onClick={endReplay}>Exit replay</button>}
      </div>
      <aside className="practice-aside">
        <Balance account={current} replay={Boolean(replay)} />
        <p className="practice-caption">{replay ? 'Your main practice account stays separate from this replay.' : 'All prices and money here are simulated.'}</p>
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
  const { account, ready } = useContext(PracticeContext);
  const { round } = account;
  const peak = Math.max(...account.history);
  return (
    <>
      <div className="practice-title"><h1>My Account</h1><p>Your practice account is saved in this browser.</p></div>
      {!ready ? <p role="status">Loading practice account…</p> : (
        <div className="practice-grid">
          <div className="practice-stack">
            <Balance account={account} />
            <History values={account.history} />
            <section className="practice-card">
              <h2>Recent trades</h2>
              {account.activity.length > 0 ? <ul className="practice-rows">
                {account.activity.slice(-8).reverse().map((trade, index) =>
                  <li key={index}><span>{trade.type === 'buy' ? 'Bought' : 'Sold'} {trade.quantity} {trade.quantity === 1 ? 'share' : 'shares'} of {trade.company}</span><strong>{money(trade.quantity * trade.price)}</strong></li>
                )}
              </ul> : <p>Your first buy or sell will appear here.</p>}
            </section>
          </div>
          <aside className="practice-stack">
            <section className="practice-card">
              <h2>Cash and shares</h2>
              <ul className="practice-rows">
                <li><span>Cash</span><strong>{money(account.cash)}</strong></li>
                {round?.shares > 0 && <li><span>{round.scenario.company} · {round.shares} {round.shares === 1 ? 'share' : 'shares'}</span><strong>{money(round.shares * priceOf(round))}</strong></li>}
              </ul>
              {!round?.shares && <p>You don’t own any shares right now.</p>}
              <Link className="practice-button practice-secondary" href="/">{round ? 'Continue practice' : 'Go to Practice'}</Link>
            </section>
            <section className="practice-card">
              <h2>Balance milestones</h2>
              <ul className="practice-rows">
                {milestones.map(value => <li key={value}><span>{money(value)}</span><strong>{peak >= value ? 'Reached' : 'Upcoming'}</strong></li>)}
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
  const { account, ready, begin, endReplay } = useContext(PracticeContext);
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
              {active ? <Link href="/" className="practice-button" onClick={endReplay}>Continue</Link>
                : <button className={done ? 'practice-secondary' : undefined}
                    disabled={!ready || (!done && (Boolean(account.round) || (index > 0 && completed.length === 0)))}
                    onClick={() => begin(scenario, done)}>{done ? 'Replay' : 'Start lesson'}</button>}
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
