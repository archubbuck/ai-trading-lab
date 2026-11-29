import {getBatch} from './batch-store.mjs';
import {digest} from './datasets.mjs';
import {approvedScheduledStrategy} from './scheduled-evaluations.mjs';
import {sessionDate} from './paper-valuation.mjs';

export async function readPaperSignal(db,tenantId,evidenceId){
 if(typeof evidenceId!=='string'||!/^[a-f0-9]{64}$/.test(evidenceId))return null;
 const evidence=await getBatch(db,tenantId,evidenceId);
 const scheduled=evidence?.scheduledEvaluation;
 const signal=scheduled?.signal;
 if(evidence?.mode!=='catalog evaluation'||evidence.status!=='complete'||signal?.version!==1||
    !/^[A-Z][A-Z0-9.-]{0,9}$/.test(signal.symbol)||!/^\d{4}-\d{2}-\d{2}$/.test(scheduled.session)||
    !/^[a-f0-9]{64}$/.test(scheduled.strategyHash??'')||
    !['hold','buy'].includes(signal.flat)||!['hold','sell'].includes(signal.holding))return null;
 return {...signal,session:scheduled.session,strategyHash:scheduled.strategyHash};
}

export async function paperSignalOrderId(bookId,signal){
 return 'signal-'+await digest([bookId,signal.session,signal.symbol]);
}

export async function validatePaperSignal(tx,{tenantId,bookId,order,now}){
 const deny=reason=>({allowed:false,reason});
 const signal=await readPaperSignal(tx,tenantId,order.signalEvidence);
 if(!signal||signal.symbol!==order.symbol)return deny('SIGNAL_NOT_FOUND');
 if(!await approvedScheduledStrategy(tx,tenantId,{
  strategy:signal.strategy,version:signal.strategyVersion,strategyHash:signal.strategyHash
 },true))return deny('STRATEGY_APPROVAL_CHANGED');
 if(now-Date.parse(signal.session)>7*86400000)return deny('SIGNAL_SESSION_EXPIRED');
 const {rows:[calendar]}=await tx.query(`
   SELECT min(session_date)::text AS next_session,
     NOT EXISTS (
       SELECT 1 FROM generate_series($1::date,$2::date-1,'1 day'::interval) day
       WHERE NOT EXISTS (SELECT 1 FROM lab_market_calendar_ranges r WHERE day::date BETWEEN r.start_date AND r.end_date)
     ) AS covered
   FROM lab_market_sessions WHERE session_date>$1
 `,[signal.session,sessionDate(now)]);
 if(!calendar.covered||calendar.next_session!==sessionDate(now))return deny('SIGNAL_SESSION_EXPIRED');
 if((await tx.query('SELECT 1 FROM lab_paper_broker_accounts WHERE book_id=$1',[bookId])).rowCount)return deny('SIGNAL_INTERNAL_ONLY');
 const {rows:[position]}=await tx.query('SELECT shares FROM lab_paper_positions WHERE book_id=$1 AND symbol=$2',[bookId,order.symbol]);
 const action=BigInt(position?.shares??0)>0n?signal.holding:signal.flat;
 return action===order.side?{allowed:true}:deny('SIGNAL_POSITION_CHANGED');
}
