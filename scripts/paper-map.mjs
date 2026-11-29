import { migrationDb } from '../lib/db.mjs';
import { BrokerMappingError,mapPaperBrokerAccount } from '../lib/paper-broker-reconciliation.mjs';

const [tenantId,bookId]=process.argv.slice(2);
const accountId=process.env.ALPACA_PAPER_ACCOUNT_ID;
if (!tenantId || !bookId || !accountId) {
  console.error('Set ALPACA_PAPER_ACCOUNT_ID and run npm run paper:map -- TENANT_ID BOOK_UUID');
  process.exitCode=1;
} else {
  const db=migrationDb();
  try { console.log(JSON.stringify(await mapPaperBrokerAccount(db,{tenantId,bookId,accountId}))); }
  catch (error) {
    console.error(error instanceof BrokerMappingError?error.message:'Paper account mapping could not be saved.');
    process.exitCode=1;
  } finally { await db.close(); }
}
