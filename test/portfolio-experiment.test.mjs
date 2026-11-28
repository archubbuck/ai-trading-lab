import test from 'node:test';
import assert from 'node:assert/strict';
import {seededRandom} from '@accelerate/testing/fixtures';
import {money} from '../lib/sdk.mjs';
import {portfolioComparison} from '../lib/benchmark-controls.mjs';
import {simulatePortfolio} from '../lib/portfolio-engine.mjs';
import {chronologicalWindows} from '../lib/walk-forward.mjs';
import {definePortfolioExperiment,evaluatePortfolioExperiment} from '../lib/portfolio-experiment.mjs';

const series=(step=1)=>Array.from({length:450},(_,i)=>({
 date:new Date(Date.UTC(2022,0,i+1)).toISOString().slice(0,10),
 open:100+i*step,close:100+i*step,volume:1000
}));
const market={assets:{A:series(1),B:series(.2)},benchmark:series(.1)};
const comparison={money,random:seededRandom,seed:42,benchmarkLabel:'SPY',benchmarkBasis:'split-adjusted price only'};
const codeVersion='0123456789abcdef0123456789abcdef01234567';

test('all controls match sessions, use lagged exposure and replay the random seed',()=>{
 const settings={...market,strategy:'trend',capital:100000,execution:{commission:1}};
 const run=simulatePortfolio(settings,money);
 const result=portfolioComparison(run,settings,comparison);
 for(const control of result.controls)assert.deepEqual(control.equity.map(p=>p.date),run.equity.map(p=>p.date));
 const [benchmark,exposure,cash,random]=result.controls;
 assert.ok(benchmark.equity[1].exposure>.99);
 assert.equal(benchmark.commission,1);
 assert.equal(exposure.equity[1].exposure,0);
 assert.ok(exposure.equity[2].exposure>0);
 assert.equal(cash.returnPct,0);
 assert.deepEqual(random,portfolioComparison(run,settings,comparison).controls[3]);
 assert.notDeepEqual(random.equity,portfolioComparison(run,settings,{...comparison,seed:123}).controls[3].equity);
});

test('holdout perturbations affect neither selection nor sensitivity',async()=>{
 const spec=await definePortfolioExperiment({strategies:['trend','sma-cross']},market,{seed:42,codeVersion});
 const strategies=['trend','sma-cross'];
 const evaluate=assets=>evaluatePortfolioExperiment(strategies.map(strategy=>({assets,benchmark:market.benchmark,strategy})),spec,comparison);
 const first=evaluate(market.assets),cutoff=chronologicalWindows(450).holdout.start;
 const shifted=evaluate(Object.fromEntries(Object.entries(market.assets).map(([id,bars])=>[id,bars.map((bar,i)=>i>=cutoff?{...bar,open:bar.open*2,close:bar.close*2}:bar)])));
 assert.equal(first.selected,shifted.selected);
 assert.equal(first.holdout.strategy,first.selected);
 assert.deepEqual(first.candidates,shifted.candidates);
 assert.deepEqual(first.sensitivity,shifted.sensitivity);
 assert.equal(first.spec.codeVersion,codeVersion);
 assert.equal(first.spec.seed,'42');
 assert.equal(first.spec.datasets[0].version.length,64);
});

test('failed hypotheses and insufficient samples produce explicit experiment outcomes',async()=>{
 const short={...market,benchmark:market.benchmark.slice(0,250)};
 const spec=await definePortfolioExperiment({strategies:['trend']},short,{seed:42,codeVersion});
 const failed=evaluatePortfolioExperiment([{...short,strategy:'trend'}],spec,comparison);
 assert.equal(failed.status,'failed');
 assert.equal(failed.holdout,null);
 assert.equal(failed.failures[0].reason,'INSUFFICIENT_SESSIONS');
 const bad={...market,assets:{A:[]}};
 const badSpec=await definePortfolioExperiment({strategies:['trend']},bad,{seed:42,codeVersion});
 const badResult=evaluatePortfolioExperiment([{...bad,strategy:'trend'}],badSpec,comparison);
 assert.equal(badResult.status,'failed');
 assert.deepEqual(badResult.failures.map(failure=>failure.reason),['SIMULATION_FAILED']);
});
