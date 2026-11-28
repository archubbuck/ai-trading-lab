import {compareExperimentMeans,validateExperiment} from '@accelerate/data/experiments';
import {digest} from './datasets.mjs';
import {portfolioComparison} from './benchmark-controls.mjs';
import {simulatePortfolio} from './portfolio-engine.mjs';
import {chronologicalWindows} from './walk-forward.mjs';

export async function definePortfolioExperiment(configuration,marketInput,{seed,codeVersion}){
 if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295)throw Error('Choose a seed between 1 and 4294967295.');
 const configVersion=await digest(configuration);
 const marketVersion=await digest(marketInput);
 const version=await digest({configVersion,codeVersion,seed,marketVersion});
 const spec={
  id:'portfolio-walk-forward',version,codeVersion,configVersion,seed:String(seed),
  datasets:[{id:'portfolio-market-input',version:marketVersion}],
  metrics:['net-return-pct'],
  arms:[
   {id:'baseline',weight:1,control:true,parameters:{allocation:.1,extraSpreadBps:0}},
   {id:'spread-stress',weight:1,parameters:{allocation:.1,extraSpreadBps:25}},
   {id:'smaller-allocation',weight:1,parameters:{allocation:.05,extraSpreadBps:0}}
  ]
 };
 validateExperiment(spec);
 return spec;
}

const mean=values=>values.reduce((sum,value)=>sum+value,0)/values.length;

export function evaluatePortfolioExperiment(settings,spec,comparison,abort){
 validateExperiment(spec);
 const failures=[];
 let windows;
 try{windows=chronologicalWindows(settings[0].benchmark.length)}
 catch(error){
  if(abort?.aborted)throw error;
  return {status:'failed',spec,windows:null,selected:null,candidates:[],sensitivity:[],holdout:null,failures:[{stage:'setup',reason:'INSUFFICIENT_SESSIONS'}],results:[]};
 }
 function evaluate(config,window,stage,arm=spec.arms[0]){
  abort?.throwIfAborted();
  const {extraSpreadBps,allocation}=arm.parameters;
  const execution={...config.execution,spreadBps:Math.min(200,(config.execution?.spreadBps??0)+extraSpreadBps)};
  try{
   return simulatePortfolio({...config,execution,allocation,startIndex:window.start,endIndex:window.end},comparison.money,abort);
  }catch(error){
   if(abort?.aborted)throw error;
   failures.push({stage,strategy:config.strategy,arm:arm.id,window,reason:'SIMULATION_FAILED'});
   return null;
  }
 }
 const results=[];
 const candidates=settings.map(config=>{
  const folds=windows.validation.map(window=>({window,run:evaluate(config,window,'validation')}));
  const valid=folds.every(fold=>fold.run);
  if(valid){
   const view=folds[0];
   results.push({strategy:config.strategy,run:view.run,
    ...portfolioComparison(view.run,{...config,startIndex:view.window.start,endIndex:view.window.end},comparison,abort)});
  }
  return {strategy:config.strategy,score:valid?mean(folds.map(fold=>fold.run.returnPct)):null,
   folds:folds.map(({window,run})=>({window,returnPct:run?.returnPct??null}))};
 });
 const ranked=candidates.filter(row=>row.score!==null).sort((a,b)=>b.score-a.score||a.strategy.localeCompare(b.strategy));
 const selected=ranked[0]?.strategy??null;
 if(!selected)return {status:'failed',spec,windows,selected,candidates,sensitivity:[],holdout:null,failures,results};

 const config=settings.find(candidate=>candidate.strategy===selected);
 const sensitivity=spec.arms.slice(1).map(arm=>{
  const folds=windows.validation.map(window=>({window,returnPct:evaluate(config,window,'sensitivity',arm)?.returnPct??null}));
  const returnPct=folds.every(fold=>fold.returnPct!==null)?mean(folds.map(fold=>fold.returnPct)):null;
  return {arm:arm.id,returnPct,differencePct:compareExperimentMeans(ranked[0].score,returnPct),folds};
 });
 const run=evaluate(config,windows.holdout,'holdout');
 const holdout=run?{
  strategy:selected,window:windows.holdout,run,
  ...portfolioComparison(run,{...config,startIndex:windows.holdout.start,endIndex:windows.holdout.end},comparison,abort)
 }:null;
 return {status:failures.length?'partial':'complete',spec,windows,selected,candidates,sensitivity,holdout,failures,results};
}
