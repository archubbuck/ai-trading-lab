import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyPracticeAction, comparePracticeRule, createPracticeAccount,
  portfolioValue, readPracticeLog, startingCash
} from '../lib/practice.mjs';

const firstTrade = [
  { type: 'start', id: 'first-trade' },
  { type: 'buy', quantity: 1 },
  { type: 'advance' },
  { type: 'finish' }
];

test('first trade carries the marked loss into the next lesson and records the receipt', () => {
  assert.equal(createPracticeAccount().cash, 10_000_000);
  const holding = readPracticeLog(JSON.stringify(firstTrade.slice(0, 2))).account;
  assert.equal(holding.cash, 9_990_000);
  assert.equal(portfolioValue(holding), startingCash);
  const finished = readPracticeLog(JSON.stringify(firstTrade)).account;
  assert.equal(finished.cash, 9_999_500);
  assert.deepEqual(finished.history, [10_000_000, 9_999_500]);
  assert.deepEqual(finished.receipts[0].trades.map(({ type, price }) => [type, price]), [
    ['buy', 10000], ['sell', 9500]
  ]);
  assert.equal(applyPracticeAction(finished, { type: 'start', id: 'price-rise' }).round.openingCash, 9_999_500);
  assert.equal(applyPracticeAction(finished, firstTrade[0]), finished);
});

test('duplicate trades and invalid balances or progress cannot be applied', () => {
  const fresh = createPracticeAccount();
  assert.equal(applyPracticeAction(fresh, { type: 'start', id: 'price-rise' }), fresh);
  const afterBuy = readPracticeLog(JSON.stringify(firstTrade.slice(0, 2))).account;
  assert.equal(applyPracticeAction(afterBuy, firstTrade[1]), afterBuy);
  assert.equal(applyPracticeAction(afterBuy, { type: 'finish' }), afterBuy);
  assert.throws(() => readPracticeLog('{"cash":150000}'));
  assert.throws(() => readPracticeLog(JSON.stringify([...firstTrade, firstTrade[3]])));
});

test('a challenge updates the same practice account and can only be completed once', () => {
  const main = readPracticeLog(JSON.stringify(firstTrade)).account;
  const challenge = { type: 'start', id: 'price-rise' };
  const started = applyPracticeAction(main, challenge);
  const bought = applyPracticeAction(started, { type: 'buy', quantity: 10 });
  const rising = applyPracticeAction(bought, { type: 'advance' });
  assert.equal(portfolioValue(rising), 10_009_500);
  const sold = applyPracticeAction(rising, { type: 'sell', quantity: 10 });
  const finished = [{ type: 'advance' }, { type: 'finish' }].reduce(applyPracticeAction, sold);
  assert.equal(finished.cash, 10_009_500);
  assert.equal(finished.receipts.length, 2);
  assert.equal(applyPracticeAction(finished, challenge), finished);
});

test('example rule uses the next price and compares the same initial cash', () => {
  const comparison = comparePracticeRule();
  assert.deepEqual(comparison.trades, [
    { day: 3, type: 'buy', price: 9600 },
    { day: 4, type: 'sell', price: 9200 }
  ]);
  assert.equal(comparison.rule, 9600);
  assert.equal(comparison.hold, 10100);
});

test('legacy lesson logs retain the original account funding', () => {
  const { account } = readPracticeLog(firstTrade, { legacy: true });
  assert.deepEqual(account.history, [1_000_000, 999_500]);
  assert.equal(account.receipts[0].openingCash, 1_000_000);
});
