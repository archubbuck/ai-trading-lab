// Pure deterministic accounting rules; amounts are integer cents and whole shares.
export function cents(value){if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,8})\.[0-9]{2}$/.test(value))throw Error('Expected positive USD decimal with two places');return BigInt(value.replace('.',''))}
export function dollars(value){const negative=value<0n;const s=(negative?-value:value).toString().padStart(3,'0');return (negative?'-':'')+s.slice(0,-2)+'.'+s.slice(-2)}
export function fillAccounting({side,shares,price,fee='0.00',cash,positionShares=0,costMinor='0'}){
 if(!['buy','sell'].includes(side)||!Number.isSafeInteger(shares)||shares<1||shares>1000000||!Number.isSafeInteger(positionShares)||positionShares<0)throw Error('Invalid fill');
 const p=cents(price),f=cents(fee),available=cents(cash),cost=BigInt(costMinor),gross=p*BigInt(shares);
 if(p<=0n||cost<0n||(!positionShares&&cost!==0n))throw Error('Invalid accounting inputs');
 if(side==='buy'){const total=gross+f;if(total>available)throw Error('Insufficient cash');return {cash:dollars(available-total),shares:positionShares+shares,costMinor:String(cost+total),gross:dollars(gross),fee:dollars(f),realized:'0.00',basisReleased:'0.00'}}
 if(shares>positionShares||gross<f)throw Error('Invalid sell quantity or fees');
 const basis=shares===positionShares?cost:cost*BigInt(shares)/BigInt(positionShares),net=gross-f;
 return {cash:dollars(available+net),shares:positionShares-shares,costMinor:String(cost-basis),gross:dollars(gross),fee:dollars(f),realized:dollars(net-basis),basisReleased:dollars(basis)}
}
export function fillLines(side,account,result){const lines=[];const add=(accountId,side,amount)=>{if(amount!=='0.00')lines.push({accountId,side,amount,currency:'USD',scale:2})};const gross=cents(result.gross),fee=cents(result.fee);if(side==='buy'){add(account,'debit',dollars(gross+fee));add('cash','credit',dollars(gross+fee))}else{add('cash','debit',dollars(gross-fee));add(account,'credit',result.basisReleased);const pnl=result.realized;if(pnl.startsWith('-'))add('realized','debit',pnl.slice(1));else add('realized','credit',pnl)}return lines}
