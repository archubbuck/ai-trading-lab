import test from 'node:test';
import assert from 'node:assert/strict';
import {runBacktest,signal} from '../lib/engine.mjs';
import {simulatePortfolio} from '../lib/portfolio-engine.mjs';
import {portfolioRequest} from '../lib/portfolio-run.mjs';
import {money} from '../lib/sdk.mjs';

const bars=values=>values.map((close,i)=>({
 date:new Date(Date.UTC(2022,0,i+1)).toISOString().slice(0,10),open:close,close
}));
const flat=length=>bars(Array(length).fill(100));

test('internal bar strength has hand-calculated thresholds and rejects missing ranges',()=>{
 const history=flat(201).map(bar=>({...bar,low:90,high:110}));
 assert.equal(signal('internal-bar-strength',[...history,{open:98,low:90,high:110,close:94}],history,false,0),'buy');
 assert.equal(signal('internal-bar-strength',[...history,{open:98,low:90,high:110,close:106}],history,true,0),'sell');
 assert.equal(signal('internal-bar-strength',[...history,{open:98,low:98,high:98,close:98}],history,false,0),'hold');
 assert.throws(()=>runBacktest({bars:flat(202),benchmark:flat(202),strategy:'internal-bar-strength'},money),/requires valid OHLC/);
 assert.throws(()=>runBacktest({bars:flat(100),benchmark:flat(100),strategy:'internal-bar-strength'},money),/202–5000/);
});

test('relative spread compares the completed bar to the prior 60 observations',()=>{
 const values=Array.from({length:204},(_,i)=>i%2?100:110);
 values[200]=80;values[201]=120;
 const asset=bars(values),reference=flat(values.length);
 assert.equal(signal('relative-spread-reversion',asset.slice(0,201),reference.slice(0,201),false,0),'buy');
 assert.equal(signal('relative-spread-reversion',asset.slice(0,202),reference.slice(0,202),true,0),'sell');
 const result=runBacktest({bars:asset,benchmark:reference,strategy:'relative-spread-reversion',costBps:0},money);
 assert.deepEqual(result.trades.slice(0,2).map(({date,side})=>({date,side})),[
  {date:asset[201].date,side:'BUY'},{date:asset[202].date,side:'SELL'}
 ]);
});

test('cross-sectional reversal ranks the biggest losers and breaks ties deterministically',()=>{
 const bench=flat(208),decline=bars([...Array(200).fill(100),80,80,80,80,80,80,80,80]);
 const lesser=bars([...Array(200).fill(100),90,90,90,90,90,90,90,90]);
 const config={assets:{Z:decline,B:lesser,A:decline},benchmark:bench,strategy:'cross-sectional-reversal',maxPositions:2,costBps:0};
 const run=simulatePortfolio(config,money);
 assert.deepEqual(run.trades.filter(fill=>fill.side==='BUY').map(fill=>fill.symbol),['A','Z']);
 assert.equal(run.trades[0].date,bench[201].date);
 assert.deepEqual(run,simulatePortfolio(config,money));
});

test('sector ranking honors regime, next-open rotation, allocation and cash reserve',async()=>{
 const bench=bars(Array.from({length:208},(_,i)=>i<200?100:i===200?110:70));
 const leader=bars([...Array(200).fill(100),150,150,150,150,150,150,150,150]);
 const second=bars([...Array(200).fill(100),135,135,135,135,135,135,135,135]);
 const config={assets:{XLK:leader,XLF:second},benchmark:bench,strategy:'sector-relative-rotation',
  maxPositions:1,allocation:.2,cashReserve:.85,costBps:0};
 const result=simulatePortfolio(config,money);
 assert.deepEqual(result.trades.map(({symbol,side,date})=>({symbol,side,date})),[
  {symbol:'XLK',side:'BUY',date:bench[201].date},{symbol:'XLK',side:'SELL',date:bench[202].date}
 ]);
 const future=bench.map((bar,index)=>index>=202?{...bar,open:500,close:500}:bar);
 const changed=simulatePortfolio({...config,benchmark:future},money);
 assert.deepEqual(changed.trades.filter(fill=>fill.date<bench[202].date),result.trades.filter(fill=>fill.date<bench[202].date));
 assert.equal(result.trades[0].shares,100);
 assert.ok(result.trades[0].cash>=85000);
 assert.throws(()=>simulatePortfolio({...config,assets:{AAPL:leader,XLF:second}},money),/supported sector ETFs/);
 assert.throws(()=>simulatePortfolio({...config,assets:{XLK:leader}},money),/at least two/);
 const request=await portfolioRequest({symbols:['XLK','XLF'],strategies:[config.strategy],start:'2022-01-01',end:'2024-01-01',
  benchmarkSymbol:'SPY',capital:100000,costBps:0,allocation:.2,cashReserve:.85},new Date('2026-01-01'));
 assert.equal(request.configuration.allocation,.2);
 assert.equal(request.configuration.cashReserve,.85);
});
