import { applyPracticeAction, practiceAction, readPracticeLog } from './practice.mjs';
import { applyPracticeTrade, practiceOrder } from './practice-trades.mjs';

function accountFromRow(row) {
  return row?.state ?? readPracticeLog(row?.actions, { legacy: Boolean(row?.actions.length) }).account;
}

export async function loadPractice(db, owner) {
  const { rows } = await db.query('SELECT actions,state FROM lab_practice_accounts WHERE owner_hash=$1', [owner]);
  return { account: accountFromRow(rows[0]) };
}

export async function recentPracticeFills(db, owner) {
  const { rows } = await db.query(
    'SELECT receipt,revision FROM lab_practice_fills WHERE owner_hash=$1 ORDER BY revision DESC LIMIT 30', [owner]
  );
  return rows.map(row => ({ ...row.receipt, revision: Number(row.revision) }));
}

async function lockAccount(tx, owner) {
  await tx.query("INSERT INTO lab_practice_accounts (owner_hash,actions) VALUES ($1,'[]') ON CONFLICT DO NOTHING", [owner]);
  const { rows } = await tx.query('SELECT actions,state FROM lab_practice_accounts WHERE owner_hash=$1 FOR UPDATE', [owner]);
  return rows[0];
}

async function writeAccount(tx, owner, account) {
  await tx.query('UPDATE lab_practice_accounts SET state=$2 WHERE owner_hash=$1', [owner, JSON.stringify(account)]);
}

export async function savePractice(db, owner, input) {
  return db.transaction(async tx => {
    const row = await lockAccount(tx, owner);
    const account = accountFromRow(row);
    if (input?.revision !== account.revision) return { status: 409, account };

    let next;
    let log;
    if (Object.hasOwn(input, 'import')) {
      if (account.revision) return { status: 409, account };
      try {
        ({ account: next, log } = readPracticeLog(input.import, { legacy: true }));
      } catch {
        return { status: 422, account };
      }
      if (!next.revision) return { status: 422, account };
    } else {
      const action = practiceAction(input.action);
      next = action && applyPracticeAction(account, action);
      if (!next || next === account) return { status: 422, account };
      if (!row.state) log = [...row.actions, action];
    }

    if (row.state || (!row.actions.length && !Object.hasOwn(input, 'import'))) {
      await writeAccount(tx, owner, next);
    } else {
      await tx.query('UPDATE lab_practice_accounts SET actions=$2 WHERE owner_hash=$1', [owner, JSON.stringify(log)]);
    }
    return { status: 200, account: next };
  });
}

export async function savePracticeTrade(db, owner, input, execution, acceptExecution = () => true) {
  const order = practiceOrder(input);
  if (!order) return { status: 422 };
  return db.transaction(async tx => {
    const account = accountFromRow(await lockAccount(tx, owner));
    const { rows: [prior] } = await tx.query(
      'SELECT request,receipt FROM lab_practice_fills WHERE owner_hash=$1 AND order_id=$2', [owner, order.id]
    );
    if (prior) {
      const original = practiceOrder(prior.request);
      if (JSON.stringify(original) !== JSON.stringify(order)) return { status: 409, account };
      return { status: 200, account, receipt: prior.receipt };
    }

    if (order.revision !== account.revision) return { status: 409, account };
    if (!acceptExecution()) return { status: 409, account };
    const fill = applyPracticeTrade(account, order, execution);
    if (!fill) return { status: 422, account };

    await tx.query(
      'INSERT INTO lab_practice_fills (owner_hash,order_id,revision,request,receipt) VALUES ($1,$2,$3,$4,$5)',
      [owner, order.id, fill.account.revision, JSON.stringify(order), JSON.stringify(fill.receipt)]
    );
    await writeAccount(tx, owner, fill.account);
    return { status: 200, ...fill };
  });
}
