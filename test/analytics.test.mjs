import test from 'node:test';
import assert from 'node:assert/strict';
import {analytics} from '../lib/analytics.mjs';
import {batchConfig,runBatch} from '../lib/batch.mjs';
test('returns, realized profit and turnover use executed fills',()=>{const run={capital:100,final:110,returnPct:10,maxDrawdownPct:0,equity:[{date:'2024-01-01',value:100},{date:'2024-01-02',value:110}],trades:[{side:'BUY',shares:1,price:50},{side:'SELL',shares:1,price:60}]};const a=analytics(run,run);assert.equal(a.expectancy,10);assert.equal(a.profitFactor,null);assert.equal(a.closedTrades,1);assert.equal(a.excessReturnPct,0);assert.equal(a.beta,1);assert.ok(Math.abs(a.turnoverPct-110)<1e-10)});
test('batch configuration rejects duplicates and unsupported strategies',()=>{const q={symbols:['AAPL'],strategies:['trend'],start:'2022-01-01',end:'2024-01-01',capital:100000,costBps:10};assert.equal(batchConfig(q,new Date('2025-01-01')).queries[0].benchmark,'SPY');assert.throws(()=>batchConfig({...q,symbols:['AAPL','aapl']},new Date('2025-01-01')));assert.throws(()=>batchConfig({...q,strategies:['unknown']},new Date('2025-01-01')))});

import {money} from '../lib/sdk.mjs';
test('leaderboards separate runs with different sessions even with the same dates and count',async()=>{
 const config=batchConfig({symbols:['AAPL','MSFT'],strategies:['trend'],start:'2023-01-01',end:'2024-12-31',capital:100000,costBps:10},new Date('2025-01-02'));
 const load=async({symbol})=>{
  const bars=Array.from({length:210},(_,index)=>({date:new Date(Date.UTC(2023,0,index*2+1+(symbol==='MSFT'&&index===203?1:0))).toISOString().slice(0,10),open:100,close:101}));
  return {bars,benchmark:bars,source:'fixture',feed:'iex',adjustment:'split'};
 };
 const result=await runBatch(config,{load,money});
 assert.equal(result.cohorts.length,2);
 const [first,second]=result.cohorts.map(cohort=>cohort[0]);
 assert.equal(first.periodStart,second.periodStart);
 assert.equal(first.periodEnd,second.periodEnd);
 assert.equal(first.sessions,second.sessions);
 assert.notEqual(first.sessionHash,second.sessionHash);
});

test('return, downside, attribution and trade metrics reconcile to hand-calculated values',()=>{
 const run={capital:100,final:99,returnPct:-1,maxDrawdownPct:10,
  equity:[{date:'2024-01-02',value:110,exposure:.4},{date:'2024-01-03',value:99,exposure:.2}],
  trades:[{side:'BUY',shares:10,price:5,commission:1},
   {side:'SELL',shares:5,price:7,realizedPnl:9,commission:1},
   {side:'SELL',shares:5,price:3,realizedPnl:-11,commission:1}]};
 const control={capital:100,returnPct:-.25,equity:[{date:'2024-01-02',value:105},{date:'2024-01-03',value:99.75}]};
 const metrics=analytics(run,control);
 const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8);
 close(metrics.cagrPct,((.99**126)-1)*100);
 close(metrics.sharpe,0);
 close(metrics.sortino,0);
 close(metrics.beta,2);
 close(metrics.alphaPct,0);
 close(metrics.profitFactor,9/11);
 close(metrics.expectancy,-1);
 close(metrics.turnoverPct,100);
 close(metrics.averageExposurePct,30);
 close(metrics.excessReturnPct,-.75);
 assert.equal(metrics.commission,3);
 const unmatched={...control,equity:[control.equity[0],{...control.equity[1],date:'2024-01-04'}]};
 assert.equal(analytics(run,unmatched).excessReturnPct,null);
 assert.equal(analytics(run,unmatched).beta,null);
});
