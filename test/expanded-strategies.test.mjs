import test from 'node:test';
import assert from 'node:assert/strict';
import {signal,runBacktest,strategies} from '../lib/engine.mjs';
import {singleAssetSpecs} from '../lib/strategy-specs.mjs';
import {simulatePortfolio} from '../lib/portfolio-engine.mjs';
import {fixedRuleValidation} from '../lib/walk-forward.mjs';
import {money} from '../lib/sdk.mjs';
const bars=values=>values.map((close,i)=>({date:new Date(Date.UTC(2022,0,i+1)).toISOString().slice(0,10),open:close,close,low:close*.99,high:close*1.01}));
const flat=bars(Array(220).fill(100)),up=bars(Array.from({length:220},(_,i)=>100+i)),down=bars(Array.from({length:220},(_,i)=>400-i));
const jump=bars([...Array(219).fill(100),120]),drop=bars([...Array(219).fill(100),80]);
const cases=[
 ['sma-cross',up,flat,down,flat],
 ['dual-momentum',up,flat,down,flat],
 ['roc',up,flat,down,flat],
 ['macd',jump,flat,drop,flat],
 ['donchian',jump,flat,drop,flat],
 ['bollinger',drop,flat,flat,flat],
 ['rsi-recovery',down,flat,up,flat],
 ['regime-trend',up,up,up,down]
];
for(const [id,entry,entryBench,exit,exitBench] of cases)test(id+' deterministic entry and exit',()=>{assert.equal(signal(id,entry,entryBench,false,0),'buy');assert.equal(signal(id,exit,exitBench,true,1),'sell');assert.equal(signal(id,entry.slice(0,199),entryBench.slice(0,199),false,0),'hold')});
test('all catalog strategies execute deterministic next-session fills',()=>{
 const asset=bars(Array.from({length:460},(_,i)=>100+i*.08+Math.sin(i/5)*8)),benchmark=bars(Array.from({length:460},(_,i)=>100+i*.04));
 assert.deepEqual(strategies.map(x=>x.id).sort(),singleAssetSpecs.map(x=>x.id).sort());
 for(const {id,version} of singleAssetSpecs){
  const settings={bars:asset,benchmark,strategy:id,capital:100000,costBps:10};
  const a=runBacktest(settings,money);assert.deepEqual(a,runBacktest(settings,money));assert.equal(a.strategyVersion,version);
  let holding=false,age=0;
  for(const trade of a.trades){const i=asset.findIndex(b=>b.date===trade.date);assert.ok(i>200);const expected=trade.side==='BUY'? 'buy':'sell';
  assert.equal(signal(id,asset.slice(0,i),benchmark.slice(0,i),holding,age),expected);
  assert.ok(Math.abs(trade.price-asset[i].open*(trade.side==='BUY'?1.001:.999))<=.00501);
  holding=trade.side==='BUY';age=0;
  // These new strategies have no age-dependent exit; legacy reversion is verified separately.
  if(id==='reversion')break;
  }
  if(id!=='benchmark'){const p=simulatePortfolio({assets:{A:asset},benchmark,strategy:id},money);assert.equal(p.strategyVersion,version);assert.ok(p.cash>=0);const v=fixedRuleValidation({assets:{A:asset},benchmark,strategy:id},money);assert.ok(v.validation.length);assert.equal(v.holdout.run.strategyVersion,version)}
 }
});
test('future data perturbations cannot change earlier simulated equity or fills',()=>{const a=bars(Array.from({length:460},(_,i)=>100+i*.1+Math.sin(i/8)*5)),b=bars(Array.from({length:460},(_,i)=>100+i*.04)),changed=a.map((x,i)=>i>=350?{...x,open:x.open*2,close:x.close*2,low:x.low*2,high:x.high*2}:x);for(const {id} of singleAssetSpecs){const run=series=>runBacktest({bars:series,benchmark:b,strategy:id},money);const first=run(a),second=run(changed);assert.deepEqual(first.equity.filter(x=>x.date<a[350].date),second.equity.filter(x=>x.date<a[350].date));assert.deepEqual(first.trades.filter(x=>x.date<a[350].date),second.trades.filter(x=>x.date<a[350].date))}});
