import {cents} from './paper-accounting.mjs';
// All prices, capital and fees are decimal strings; policy is fixed and server-owned.
export const paperRiskPolicy=Object.freeze({positionBps:1000,exposureBps:8000,reserveBps:2000,drawdownBps:1000,dailyLossBps:300,maxQuoteAgeMs:90000,maxPositions:8});
export function assessPaperOrder(input,policy=paperRiskPolicy){
 if(input.halted!==false)return {allowed:false,reason:'HALTED'};
 if(input.approved!==true)return {allowed:false,reason:'APPROVAL_REQUIRED'};
 return assessPaperProposal(input,policy);
}
export function assessPaperProposal({halted,reconciled,cash,equity,peakEquity,dayOpeningEquity,positions,order,quotes,now=new Date()},policy=paperRiskPolicy){
 const deny=reason=>({allowed:false,reason});
 try{
 if(halted!==false)return deny('HALTED');
 if(reconciled!==true)return deny('RECONCILIATION_REQUIRED');
 if(!Number.isFinite(now.getTime())||!Array.isArray(positions)||!quotes||!order||!['buy','sell'].includes(order.side)||!Number.isSafeInteger(order.shares)||order.shares<1||order.shares>1000000||!/^[A-Z][A-Z0-9.-]{0,9}$/.test(order.symbol))return deny('INVALID_ORDER');
 const c=cents(cash),e=cents(equity),peak=cents(peakEquity),opening=cents(dayOpeningEquity),fee=cents(order.fee??'0.00');
 if(e<=0n||peak<=0n||opening<=0n||peak<e)return deny('INVALID_EQUITY');
 if((peak-e)*10000n>=peak*BigInt(policy.drawdownBps))return deny('DRAWDOWN_LIMIT');
 if((opening-e)*10000n>=opening*BigInt(policy.dailyLossBps))return deny('DAILY_LOSS_LIMIT');
 const quote=s=>{const q=Object.hasOwn(quotes,s)?quotes[s]:null;const age=now.getTime()-Date.parse(q?.at);if(!q||!Number.isFinite(age)||age<0||age>policy.maxQuoteAgeMs)throw Error('STALE_QUOTE');const price=cents(q.price);if(price<=0n)throw Error('INVALID_QUOTE');return price};
 const holdings=new Map();let exposure=0n;
 for(const p of positions){if(!/^[A-Z][A-Z0-9.-]{0,9}$/.test(p.symbol)||!Number.isSafeInteger(p.shares)||p.shares<0||holdings.has(p.symbol))return deny('INVALID_POSITIONS');holdings.set(p.symbol,p.shares);if(p.shares)exposure+=BigInt(p.shares)*quote(p.symbol)}
 if(c+exposure!==e)return deny('EQUITY_MISMATCH');
 const price=quote(order.symbol),limit=cents(order.limitPrice),quantity=BigInt(order.shares),held=holdings.get(order.symbol)??0;
 if(limit<=0n)return deny('INVALID_LIMIT');
 if(order.side==='sell'){if(order.shares>held||limit*quantity<fee)return deny('INVALID_SELL');return {allowed:true,reason:'OK'}}
 if(price>limit)return deny('LIMIT_BELOW_QUOTE');
 const total=limit*quantity+fee,position=BigInt(held)*price+limit*quantity;
 if(total>c)return deny('INSUFFICIENT_CASH');
 const marked=e-fee-(limit-price)*quantity;
 if(marked<=0n)return deny('INVALID_EQUITY');
 if((c-total)*10000n<marked*BigInt(policy.reserveBps))return deny('CASH_RESERVE');
 if(position*10000n>marked*BigInt(policy.positionBps))return deny('POSITION_LIMIT');
 if((exposure+limit*quantity)*10000n>marked*BigInt(policy.exposureBps))return deny('EXPOSURE_LIMIT');
 if(!held&&[...holdings.values()].filter(n=>n>0).length>=policy.maxPositions)return deny('POSITION_COUNT');
 return {allowed:true,reason:'OK'};
 }catch(e){return deny(['STALE_QUOTE','INVALID_QUOTE'].includes(e?.message)?e.message:'INVALID_RISK_INPUT')}
}
