export const startingCash = 10_000_000;
const legacyStartingCash = 1_000_000;
export const milestones = openingCash => [10_000, 25_000, 50_000].map(gain => openingCash + gain);

export const scenarios = [
  { id: 'first-trade', title: 'Your first trade', company: 'Cedar Bikes', objective: 'Buy a share, see its price change, and sell it.', prices: [10000, 9500], badge: 'First trade' },
  { id: 'price-rise', title: 'When a price goes up', company: 'Harbor Coffee', objective: 'See how a rising price affects the shares you own.', prices: [5000, 6000, 5500], badge: 'Price moves' },
  { id: 'price-drop', title: 'Hold or sell?', company: 'Fern Solar', objective: 'Decide what to do after a price falls.', prices: [8000, 6500, 8500], badge: 'Decision maker' },
  { id: 'practice-round', title: 'Practice on your own', company: 'Juniper Books', objective: 'Choose when to buy, sell, or wait across six price changes.', prices: [3000, 3200, 2700, 3700, 3400, 4800, 4200], badge: 'Independent practice' }
];

export const money = cents => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2
}).format(cents / 100);

export function priceOf(round) {
  return round.scenario.prices[round.day];
}

export function portfolioValue(account) {
  return account.cash + (account.round ? account.round.shares * priceOf(account.round) : 0);
}

export function createPracticeAccount(openingCash = startingCash) {
  return { cash: openingCash, round: null, receipts: [], activity: [], history: [openingCash], revision: 0 };
}

function record(account, changes) {
  const updated = { ...account, ...changes, revision: account.revision + 1 };
  const value = portfolioValue(updated);
  return value === account.history.at(-1) ? updated : { ...updated, history: [...account.history, value] };
}

export function applyPracticeAction(account, action) {
  const round = account.round;
  if (action.type === 'start') {
    const scenario = scenarios.find(item => item.id === action.id);
    if (!scenario || round || account.receipts.some(receipt => receipt.id === scenario.id)) return account;
    if (scenario !== scenarios[0] && !account.receipts.length) return account;
    return record(account, { round: { scenario, day: 0, shares: 0, traded: false, openingCash: account.cash, firstTrade: account.activity.length } });
  }
  if (!round) return account;

  const price = priceOf(round);
  const lastDay = round.day === round.scenario.prices.length - 1;
  const guided = round.scenario.id === scenarios[0].id;

  if (action.type === 'buy' || action.type === 'sell') {
    const buying = action.type === 'buy';
    const quantity = action.quantity;
    if (round.traded || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) return account;
    if (guided && (!buying || lastDay || quantity !== 1)) return account;
    if (buying ? quantity * price > account.cash : quantity > round.shares) return account;
    const shares = buying ? quantity : -quantity;
    return record(account, {
      cash: account.cash - shares * price,
      round: { ...round, shares: round.shares + shares, traded: true },
      activity: [...account.activity, { type: action.type, company: round.scenario.company, quantity, price, revision: account.revision + 1 }]
    });
  }
  if (action.type === 'advance' && !lastDay && (!guided || round.shares === 1)) {
    return record(account, { round: { ...round, day: round.day + 1, traded: false } });
  }
  if (action.type === 'finish' && lastDay) {
    const cash = portfolioValue(account);
    const activity = round.shares
      ? [...account.activity, { type: 'sell', company: round.scenario.company, quantity: round.shares, price, revision: account.revision + 1 }]
      : account.activity;
    const trades = activity.slice(round.firstTrade);
    const lessonCash = trades.reduce((balance, trade) => {
      const proceeds = trade.quantity * trade.price;
      return balance + (trade.type === 'buy' ? -proceeds : proceeds);
    }, round.openingCash);
    const receipt = { id: round.scenario.id, openingCash: round.openingCash, cash: lessonCash, trades };
    return record(account, { cash, round: null, receipts: [...account.receipts, receipt], activity });
  }
  return account;
}

export function practiceAction(input) {
  if (!input || typeof input !== 'object') return null;
  switch (input.type) {
    case 'start':
      return scenarios.some(scenario => scenario.id === input.id) ? { type: 'start', id: input.id } : null;
    case 'buy':
    case 'sell':
      return Number.isInteger(input.quantity) && input.quantity >= 1 && input.quantity <= 10
        ? { type: input.type, quantity: input.quantity } : null;
    case 'advance':
    case 'finish':
      return { type: input.type };
    default:
      return null;
  }
}

export function readPracticeLog(raw, { legacy = false } = {}) {
  const events = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
  if (!Array.isArray(events) || events.length > 64) throw new Error('Invalid practice history.');
  const log = [];
  let account = createPracticeAccount(legacy ? legacyStartingCash : startingCash);
  for (const event of events) {
    const action = practiceAction(event);
    if (!action) throw new Error('Invalid practice action.');
    const next = applyPracticeAction(account, action);
    if (next === account) throw new Error('Invalid practice action.');
    log.push(action);
    account = next;
  }
  return { log, account };
}

export function comparePracticeRule() {
  // Fictional closes. Each decision uses completed prices and trades at the following price.
  const prices = [10000, 10500, 9600, 9200, 9800, 10100];
  let cash = prices[0];
  let shares = 0;
  const trades = [];
  for (let day = 2; day < prices.length; day += 1) {
    const price = prices[day];
    const rising = prices[day - 1] > prices[day - 2];
    if (rising && !shares && cash >= price) {
      cash -= price;
      shares = 1;
      trades.push({ day: day + 1, type: 'buy', price });
    } else if (!rising && shares) {
      cash += price;
      shares = 0;
      trades.push({ day: day + 1, type: 'sell', price });
    }
  }
  return { prices, trades, rule: cash + shares * prices.at(-1), hold: prices.at(-1) };
}
