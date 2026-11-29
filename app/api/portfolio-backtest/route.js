import {audited} from '../../../lib/operations.mjs';
import {access,forbidden} from '../../../lib/access.mjs';
import {alpacaHistory} from '../../../lib/alpaca.mjs';
import {saveBatch} from '../../../lib/batch-store.mjs';
import {evaluatePreparedPortfolio,loadPortfolio,portfolioEngineVersion,portfolioRequest} from '../../../lib/portfolio-run.mjs';
import {runtimeDb} from '../../../lib/db.mjs';

export const runtime='nodejs';
export const maxDuration=60;
const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});


function plotPoints(points,limit=240){
 if(points.length<=limit)return points;
 return Array.from({length:limit},(_,i)=>points[Math.floor(i*(points.length-1)/(limit-1))]);
}
function presentRun({run:{orders,trades,equity,...run},controls,...rest}){
 return {...rest,run:{...run,trades:trades.slice(-200),equity:plotPoints(equity)},tradeCount:trades.length,orderCount:orders.length,
  controls:controls.map(control=>({...control,equity:plotPoints(control.equity)}))};
}

export async function POST(req){
 const subject=await access(req,'backtests.run');
 if(!subject)return forbidden();
 return audited('portfolio.run',subject,async()=>{
  let input;
  const raw=await req.text();
  if(raw.length>1800000)return respond({error:'Portfolio input exceeds the upload limit'},413);
  try{input=JSON.parse(raw)}catch{return respond({error:'Invalid portfolio JSON'},400)}
  if(!input||typeof input!=='object'||Array.isArray(input))return respond({error:'Invalid portfolio request'},400);
  if(subject.local&&!input.dataset)return forbidden();
  if(!input.dataset&&raw.length>16000)return respond({error:'Provider request is too large'},413);
  try{
   const abort=AbortSignal.any([req.signal,AbortSignal.timeout(45000)]);
   const request=await portfolioRequest(input);
   const prepared=await loadPortfolio(request,alpacaHistory,abort);
   const gitSha=process.env.VERCEL_GIT_COMMIT_SHA;
   const codeVersion=/^[a-f0-9]{40}$/.test(gitSha??'')?gitSha:'portfolio-engine-'+portfolioEngineVersion;
   const result=await evaluatePreparedPortfolio(prepared,abort,codeVersion);
   const {dataset,experiment,results}=result;
   const id=await saveBatch(subject.local?null:runtimeDb(),result,subject.tenantId);
   return respond({...result,dataset:undefined,marketInput:undefined,source:dataset?dataset.provenance:{source:'Alpaca IEX, split adjusted'},id,
    results:results.map(presentRun),
    ...(experiment?{experiment:{...experiment,holdout:experiment.holdout?presentRun(experiment.holdout):null}}:{})
   });
  }catch(error){
   const original=error?.message;
   const explain=['Held security has no executable or valuation bar','Fractional split entitlement requires sourced cash-in-lieu',
    'Simultaneous split and dividend require sourced entitlement units','Invalid or incomplete exchange session',
    'Benchmark must cover the supplied exchange calendar','Version 1 requires raw security bars and a declared benchmark series','Total-return benchmarks require a named source','Choose a seed between 1 and 4294967295.',
    'Portfolio ranking requires at least two securities','Sector rotation requires distinct sector ETF symbols',
    'Sector rotation requires supported sector ETFs','Internal bar strength requires valid OHLC bars','Invalid raw bar range',
    'Invalid point-in-time evidence','Invalid filing facts','Invalid earnings release evidence',
    'Strategy requires imported point-in-time evidence','Document dataset and calendar provenance','Invalid or overlapping history','Unverifiable corporate action','Missing bar for an eligible security'];
   return respond({error:explain.includes(original)?original:'Portfolio run failed. Check the dataset, execution settings and session coverage.'},400);
  }
 });
}
