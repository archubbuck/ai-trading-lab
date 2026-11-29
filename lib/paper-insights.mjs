import {paperRiskPolicy} from './paper-risk.mjs';

export async function portfolioValuations(db,{tenantId,bookId}){
 const {rows}=await db.query(`
  SELECT v.observed_at,v.session_date::text,v.cash_minor::text,v.equity_minor::text,
   v.positions,v.benchmark_minor::text,v.benchmark_at,v.price_source,v.recorded_at
  FROM lab_paper_valuations v JOIN lab_paper_books b ON b.id=v.book_id
  WHERE b.tenant_id=$1 AND v.book_id=$2 ORDER BY v.observed_at DESC LIMIT 120
 `,[tenantId,bookId]);
 return rows.reverse();
}

export function quoteSnapshotStatus(valuation,cashMinor,positions,now=new Date()){
 if(!valuation)return 'unavailable';
 const active=positions.filter(p=>BigInt(p.shares)>0n);
 const matches=valuation.cash_minor===String(cashMinor)&&active.length===valuation.positions.length&&
  active.every(p=>valuation.positions.some(q=>q.symbol===p.symbol&&q.shares===String(p.shares)));
 if(!matches)return 'holdings-changed';
 if(valuation.price_source)return 'session-close';
 const fresh=stamp=>{
  const age=now.getTime()-Date.parse(stamp);
  return Number.isFinite(age)&&age>=0&&age<=paperRiskPolicy.maxQuoteAgeMs;
 };
 return fresh(valuation.observed_at)&&valuation.positions.every(p=>fresh(p.quoteAt))?'current':'stale';
}
