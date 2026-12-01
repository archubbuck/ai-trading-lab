import { applyPracticeAction, practiceAction, readPracticeLog } from './practice.mjs';

export async function loadPractice(db, owner) {
  const { rows } = await db.query('SELECT actions FROM lab_practice_accounts WHERE owner_hash=$1', [owner]);
  return readPracticeLog(rows[0]?.actions);
}

export async function savePractice(db, owner, input) {
  const saved = await loadPractice(db, owner);
  if (input?.revision !== saved.account.revision) return { status: 409, account: saved.account };

  let next;
  if (Object.hasOwn(input, 'import')) {
    if (saved.log.length) return { status: 409, account: saved.account };
    try {
      next = readPracticeLog(input.import);
    } catch {
      return { status: 422, account: saved.account };
    }
    if (!next.log.length) return { status: 422, account: saved.account };
  } else {
    const action = practiceAction(input.action);
    const account = action && applyPracticeAction(saved.account, action);
    if (!account || account === saved.account) return { status: 422, account: saved.account };
    next = { log: [...saved.log, action], account };
  }

  const params = [owner, JSON.stringify(next.log)];
  const result = saved.log.length
    ? await db.query(`
        UPDATE lab_practice_accounts SET actions=$2
        WHERE owner_hash=$1 AND jsonb_array_length(actions)=$3
        RETURNING owner_hash
      `, [...params, saved.log.length])
    : await db.query(`
        INSERT INTO lab_practice_accounts (owner_hash,actions) VALUES ($1,$2)
        ON CONFLICT DO NOTHING RETURNING owner_hash
      `, params);
  if (!result.rows.length) return { status: 409, account: (await loadPractice(db, owner)).account };
  return { status: 200, account: next.account };
}
