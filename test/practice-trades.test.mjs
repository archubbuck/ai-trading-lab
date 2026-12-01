import assert from 'node:assert/strict';
import test from 'node:test';
import { createPracticeAccount } from '../lib/practice.mjs';
import { applyPracticeTrade, practiceOrder } from '../lib/practice-trades.mjs';

const order = {
  id: '1be1d438-0a61-444d-8cc2-40b714e135cb', revision: 0,
  instrumentId: 'property:fixture', side: 'buy', budgetCents: 100_000
};
const execution = {
  instrumentId: order.instrumentId, priceUsd: '400000', quantityIncrementAtoms: '1',
  source: 'Fixture', observationId: 'estimate-1',
  observedAt: '2026-11-28T12:00:00Z', filledAt: '2026-11-28T12:00:01Z'
};

test('USD budgets buy fractional property units or whole shares using the same accounting', () => {
  const property = applyPracticeTrade(createPracticeAccount(), practiceOrder(order), execution);
  assert.equal(property.receipt.quantityAtoms, '250000');
  assert.equal(property.receipt.totalCents, 100_000);
  assert.equal(property.account.cash, 9_900_000);

  const stock = { ...order, instrumentId: 'stock:aapl', budgetCents: 25_000 };
  const quote = { ...execution, instrumentId: stock.instrumentId, priceUsd: '101.01', quantityIncrementAtoms: '100000000' };
  const filled = applyPracticeTrade(property.account, practiceOrder(stock), quote);
  assert.equal(filled.receipt.quantityAtoms, '200000000');
  assert.equal(filled.account.cash, 9_879_798);
  assert.equal(filled.account.positions.length, 2);
  assert.equal(applyPracticeTrade(filled.account, practiceOrder({ ...stock, budgetCents: 9_900_000 }), quote), null);
});

test('fractional orders round cash conservatively and reject sells above holdings', () => {
  const buy = practiceOrder({ ...order, budgetCents: 1 });
  const quote = { ...execution, priceUsd: '300000' };
  const opened = applyPracticeTrade(createPracticeAccount(), buy, quote);
  assert.equal(opened.receipt.quantityAtoms, '3');
  assert.equal(opened.receipt.totalCents, 1);
  const sell = practiceOrder({ ...order, side: 'sell', quantityAtoms: '4' });
  assert.equal(applyPracticeTrade(opened.account, sell, quote), null);
  const sellAll = practiceOrder({ ...order, side: 'sell', sellAll: true });
  const closed = applyPracticeTrade(opened.account, sellAll, quote);
  assert.deepEqual(closed.account.positions, []);
  assert.equal(closed.receipt.totalCents, 0);
});
