import {simulatePortfolio} from './portfolio-engine.mjs';
import {analytics} from './analytics.mjs';
// Fixed rules, disjoint evaluation intervals. Each fold starts flat and uses preceding bars only for warmup.
export function chronologicalWindows(length,{validationSessions=63,holdoutSessions=126,minimumTraining=252}={}){
 if(![length,validationSessions,holdoutSessions,minimumTraining].every(Number.isSafeInteger)||validationSessions<2||holdoutSessions<2||minimumTraining<200||length<minimumTraining+validationSessions+holdoutSessions)throw Error('Insufficient data for chronological validation');
 const holdoutStart=length-holdoutSessions;
 const folds=[];
 for(let start=minimumTraining;start+validationSessions<=holdoutStart;start+=validationSessions)folds.push({start,end:start+validationSessions});
 // Leave any trailing incomplete validation window unused; holdout never participates in ranking.
 return {training:{start:0,end:minimumTraining},validation:folds,holdout:{start:holdoutStart,end:length}};
}
export function fixedRuleValidation(config,money,options={},abort){
 const windows=chronologicalWindows(config.benchmark.length,options);
 const evaluate=window=>{const run=simulatePortfolio({...config,startIndex:window.start,endIndex:window.end},money,abort);return {window,metrics:analytics(run),run}};
 return {windows,validation:windows.validation.map(evaluate),holdout:evaluate(windows.holdout),policy:'fixed rules; flat restart each fold; no parameter fitting; holdout is reported, never used for selection'};
}
