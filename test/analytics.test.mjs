import test from 'node:test';
import assert from 'node:assert/strict';
import {analytics} from '../lib/analytics.mjs';
import {batchConfig} from '../lib/batch.mjs';
test('returns, realized profit and turnover use executed fills',()=>{const run={capital:100,final:110,returnPct:10,maxDrawdownPct:0,equity:[{date:'2024-01-01',value:100},{date:'2024-01-02',value:110}],trades:[{side:'BUY',shares:1,price:50},{side:'SELL',shares:1,price:60}]};const a=analytics(run,run);assert.equal(a.expectancy,10);assert.equal(a.profitFactor,null);assert.equal(a.closedTrades,1);assert.equal(a.excessReturnPct,0);assert.equal(a.beta,1);assert.ok(Math.abs(a.turnoverPct-110)<1e-10)});
test('batch configuration rejects duplicates and unsupported strategies',()=>{const q={symbols:['AAPL'],strategies:['trend'],start:'2022-01-01',end:'2024-01-01',capital:100000,costBps:10};assert.equal(batchConfig(q,new Date('2025-01-01')).queries[0].benchmark,'SPY');assert.throws(()=>batchConfig({...q,symbols:['AAPL','aapl']},new Date('2025-01-01')));assert.throws(()=>batchConfig({...q,strategies:['unknown']},new Date('2025-01-01')))});
