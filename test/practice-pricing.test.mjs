import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleObservation, priceWithinTolerance } from '../lib/practice-pricing.mjs';

test('stock orders respect the exchange session while crypto trades through weekends', () => {
  const observedAt = '2026-11-28T17:00:00Z';
  const input = { observedAt, now: Date.parse(observedAt) + 1000, bid: 100, ask: 101 };
  assert.equal(eligibleObservation({ ...input, kind: 'stock' }), false);
  assert.equal(eligibleObservation({ ...input, kind: 'crypto' }), true);
  const time = Date.parse('2026-11-27T17:59:59Z');
  const session = { open: '2026-11-27T14:30:00Z', close: '2026-11-27T18:00:00Z' };
  assert.equal(eligibleObservation({ ...input, kind: 'stock', session, now: time, observedAt: new Date(time).toISOString() }), true);
  assert.equal(eligibleObservation({ ...input, kind: 'stock', session, now: time + 1000, observedAt: new Date(time).toISOString() }), false);
});

test('stale or crossed prices are rejected and changed fills require confirmation', () => {
  const observedAt = '2026-11-28T17:00:00Z';
  const now = Date.parse(observedAt);
  const input = { observedAt, bid: 100, ask: 100 };
  assert.equal(eligibleObservation({ ...input, now: now + 31_000, kind: 'crypto' }), false);
  assert.equal(eligibleObservation({ ...input, now: now + 86_400_000, kind: 'property' }), true);
  assert.equal(eligibleObservation({ ...input, now: now + 259_200_001, kind: 'property' }), false);
  assert.equal(eligibleObservation({ ...input, now, bid: 101, kind: 'crypto' }), false);
  assert.equal(priceWithinTolerance('100', '100.50'), true);
  assert.equal(priceWithinTolerance('100', '100.51'), false);
});
