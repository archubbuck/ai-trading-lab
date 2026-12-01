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
  const holding = readPracticeLog(JSON.stringify(firstTrade.slice(0, 2))).account;
  assert.equal(holding.cash, 90000);
  assert.equal(portfolioValue(holding), startingCash);
  const finished = readPracticeLog(JSON.stringify(firstTrade)).account;
  assert.equal(finished.cash, 99500);
  assert.deepEqual(finished.history, [100000, 99500]);
  assert.deepEqual(finished.receipts[0].trades.map(({ type, price }) => [type, price]), [
    ['buy', 10000], ['sell', 9500]
  ]);
  assert.equal(applyPracticeAction(finished, { type: 'start', id: 'price-rise' }).round.openingCash, 99500);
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

test('challenge trade constraints and replay isolation preserve practice balances', () => {
  const main = readPracticeLog(JSON.stringify(firstTrade)).account;
  const replay = createPracticeAccount({ replay: true });
  const started = applyPracticeAction(replay, { type: 'start', id: 'price-rise' });
  const bought = applyPracticeAction(started, { type: 'buy', quantity: 10 });
  const rising = applyPracticeAction(bought, { type: 'advance' });
  assert.equal(portfolioValue(rising), 110000);
  const sold = applyPracticeAction(rising, { type: 'sell', quantity: 10 });
  const finished = [{ type: 'advance' }, { type: 'finish' }].reduce(applyPracticeAction, sold);
  assert.equal(finished.cash, 110000);
  assert.equal(main.cash, 99500);
  assert.equal(main.receipts.length, 1);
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
