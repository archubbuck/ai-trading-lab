import assert from 'node:assert/strict';
import test from 'node:test';
import { annualFinancials } from '../lib/stock-fundamentals.mjs';

test('annual SEC figures exclude quarters and use the latest reported value for a fiscal period', () => {
  const fact = (start, filed, val, form = '10-K') => ({ start, end: '2025-12-31', filed, form, val });
  const financials = annualFinancials({ facts: { 'us-gaap': {
    Revenues: { units: { USD: [
      fact('2025-01-01', '2026-02-12', 110),
      fact('2025-01-01', '2026-04-12', 125, '10-K/A'),
      fact('2025-10-01', '2026-03-12', 30),
      fact('2025-01-01', '2026-05-12', 99, '10-Q')
    ] } },
    Assets: { units: { USD: [fact(undefined, '2026-02-12', 850)] } }
  } } });
  assert.deepEqual(financials, {
    periods: ['2025-12-31'],
    rows: [{ label: 'Revenue', values: [125] }, { label: 'Total assets', values: [850] }]
  });
});
