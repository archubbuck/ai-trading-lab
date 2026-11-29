import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {runBacktest,strategies} from '../../../lib/engine.mjs';
import {money,fixture,logger,systemClock} from '../../../lib/sdk.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
export const runtime='nodejs';
export const maxDuration=60;
export async function POST(req){
  const subject=await access(req,'backtests.run');if(!subject)return forbidden();
  return audited('backtest.run',subject,async()=>{
 try{
    const raw=await req.text();
    if(raw.length>2000000)return Response.json({error:'Payload too large'},{status:413});
    const input=JSON.parse(raw);
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Expected an object');
    if(!strategies.some(s=>s.id===input.strategy)||!Number.isFinite(input.capital)||input.capital<100||input.capital>1e8||!Number.isFinite(input.costBps)||input.costBps<0||input.costBps>100)throw Error('Invalid backtest configuration');
    const source=input.source??(input.bars?'upload':'synthetic');
    if(!['alpaca','upload','synthetic'].includes(source))throw Error('Invalid data source');
    if(subject.local&&source==='alpaca')return forbidden();
    const data=source==='alpaca'?await alpacaHistory(input,req.signal):source==='upload'?{bars:input.bars,benchmark:input.benchmark,source:'user-supplied'}:{...fixture(42,{ranges:input.strategy==='internal-bar-strength'}),source:'synthetic fixture'};
    const result=runBacktest({bars:input.strategy==='benchmark'?data.benchmark:data.bars,benchmark:data.benchmark,strategy:input.strategy,capital:input.capital,costBps:input.costBps},money);
    logger.info('Backtest completed',{strategy:result.strategy,source:data.source});
    return Response.json({...result,source:data.source,feed:data.feed,adjustment:data.adjustment,symbol:data.symbol,benchmarkSymbol:data.benchmarkSymbol,requestedStart:data.requestedStart,requestedEnd:data.requestedEnd,datasetId:data.datasetId,cacheHit:data.cacheHit,retrievedAt:data.retrievedAt,observationCount:data.bars.length,runAt:systemClock.now().toISOString()},{headers:{'Cache-Control':'no-store'}});
  }catch(error){
  const explain=['Internal bar strength requires valid OHLC bars','Provide 202–5000 daily bars'];
  return Response.json({error:explain.includes(error?.message)?error.message:'Backtest failed; verify inputs and market data availability'},{status:400,headers:{'Cache-Control':'no-store'}});
 }
});
}
