import test from 'node:test';import assert from 'node:assert/strict';import {runBacktest,validateBars,signal} from '../lib/engine.mjs';
// Independent integer-cent test adapter; SDK integration tested separately.
const money={of:n=>Math.round(n*100),number:n=>n/100,add:(a,b)=>a+b,sub:(a,b)=>a-b,times:(a,n)=>a*n};
const bars=Array.from({length:230},(_,i)=>({date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),open:100+i,close:100+i}));
test('next-open execution, bounded cash and deterministic replay',()=>{const cfg={bars,benchmark:bars,strategy:'benchmark'};const r=runBacktest(cfg,money);assert.equal(r.trades[0].date,bars[201].date);assert.equal(r.trades[0].price,301.3);assert.ok(r.cash>=90000);assert.deepEqual(r,runBacktest(cfg,money));assert.ok(r.final>100000)});
test('cost reduces return',()=>{const cfg={bars,benchmark:bars,strategy:'benchmark'};assert.ok(runBacktest({...cfg,costBps:0},money).final>runBacktest({...cfg,costBps:100},money).final)});
test('invalid inputs rejected',()=>{assert.throws(()=>validateBars(bars.slice(0,10)));assert.throws(()=>validateBars([...bars].reverse()));assert.throws(()=>runBacktest({bars,benchmark:bars,strategy:'benchmark',costBps:-1},money));assert.throws(()=>runBacktest({bars,benchmark:bars.slice(1),strategy:'benchmark'},money))});
test('trend signal uses only current and preceding bars',()=>{assert.equal(signal('trend',bars.slice(0,200),bars.slice(0,200),false,0),'buy');assert.equal(signal('trend',bars.slice(0,199),bars.slice(0,199),false,0),'hold')});
