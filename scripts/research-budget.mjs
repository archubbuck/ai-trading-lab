import { createPostgresUsageBudgetStore } from '@accelerate/ai/usage/postgres';
import { migrationDb } from '../lib/db.mjs';
import { draftBudgetScope, monthlyDraftBudgetId } from '../lib/research-ai.mjs';

const [action, month, limit] = process.argv.slice(2);
if (!['define', 'report'].includes(action) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month ?? '') ||
    (action === 'define' && !/^[1-9]\d{0,11}$/.test(limit ?? ''))) {
  throw Error('Usage: npm run research:budget -- define YYYY-MM LIMIT_MICRODOLLARS | report YYYY-MM');
}
const startsAt = new Date(month + '-01T00:00:00Z');
const endsAt = new Date(Date.UTC(startsAt.getUTCFullYear(), startsAt.getUTCMonth() + 1, 1));
const id = monthlyDraftBudgetId(startsAt);
const db = migrationDb();
try {
  const store = createPostgresUsageBudgetStore(db);
  if (action === 'define') await store.defineBudget({ id, scope: draftBudgetScope, startsAt, endsAt, limitMicros: BigInt(limit) });
  console.log(JSON.stringify(await store.report(id) ?? { id, configured: false },
    (_key, value) => typeof value === 'bigint' ? value.toString() : value));
} finally {
  await db.close();
}
