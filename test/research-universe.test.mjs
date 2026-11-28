import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeResearchDataset,researchUniverse} from '../lib/research-universe.mjs';
import {simulatePortfolio} from '../lib/portfolio-engine.mjs';
import {analytics} from '../lib/analytics.mjs';
import {money} from '../lib/sdk.mjs';

import {researchDatasetFixture} from './support/research-dataset.mjs';

const normalize=input=>normalizeResearchDataset(input,'2025-01-01');
test('point-in-time membership hides unpublished entries and removals and preserves renamed identity',()=>{
 const data=normalize(researchDatasetFixture()),u=researchUniverse(data),d=i=>data.sessions[i].date;
 assert.equal(u.eligible('security-A',d(202)),false);
 assert.equal(u.eligible('security-A',d(203)),true);
 assert.equal(u.eligible('security-A',d(212)),true);
 assert.equal(u.eligible('security-A',d(213)),false);
 assert.equal(u.symbol('security-A',d(205)),'OLD');
 assert.equal(u.symbol('security-A',d(206)),'NEW');
 assert.equal(u.history('security-A',204).at(-1).close,304);
 assert.equal(u.history('security-A',205).at(-2).close,152);
 assert.ok(data.sessions.every(s=>s.date!=='2023-07-04'));
});

test('raw accounting applies a split and dividend once and reconciles partial fills and fees',()=>{
 const data=normalize(researchDatasetFixture()),d=i=>data.sessions[i].date;
 const run=simulatePortfolio({dataset:data,strategy:'trend',execution:{spreadBps:20,commission:1,participation:.1}},money);
 const first=run.trades[0];
 assert.equal(first.date,d(204));
 assert.equal(first.shares,10);
 assert.equal(first.commission,1);
 assert.equal(run.orders[0].status,'partial');
 assert.equal(run.orders[0].decisionDate,d(203));
 assert.equal(run.corporateActions[0].after,20);
 const dividend=run.corporateActions.filter(a=>a.actionId==='div-1');
 assert.deepEqual(dividend.map(a=>[a.date,a.type,a.amount]),[[d(208),'dividend-accrued',25],[d(216),'dividend-paid',25]]);
 assert.equal(run.equity.find(e=>e.date===d(208)).dividendReceivable,25);
 const sells=run.trades.filter(t=>t.side==='SELL');
 assert.equal(sells[0].date,d(214));
 assert.ok(sells.every(t=>t.symbol==='NEW'));
 assert.equal(sells.length,2);
 const proceeds=sells.reduce((sum,t)=>sum+t.shares*t.price-t.commission,0);
 assert.ok(Math.abs(run.cash-(100000-first.shares*first.price-first.commission+proceeds+25))<.0001);
 assert.equal(run.openPositions.length,0);
 assert.equal(analytics(run).closedTrades,2);
});

test('future executions never consult next-open session volume or future corporate actions for sizing',()=>{
 const input=researchDatasetFixture(),settings={strategy:'trend',endIndex:205,execution:{participation:.1}};
 const first=simulatePortfolio({...settings,dataset:normalize(input)},money);
 input.securities[0].bars[204].volume=0;
 input.securities[0].actions[0].numerator=4;
 assert.deepEqual(simulatePortfolio({...settings,dataset:normalize(input)},money),first);
});

test('rejects adjusted inputs, weekend sessions, duplicate events and an unsupported delisting fill',()=>{
 const adjusted=researchDatasetFixture();adjusted.adjustment='split';assert.throws(()=>normalize(adjusted),/raw/);
 const weekend=researchDatasetFixture();weekend.sessions[0]={date:'2023-01-01',open:'2023-01-01T14:30:00.000Z',close:'2023-01-01T20:00:00.000Z'};assert.throws(()=>normalize(weekend),/exchange session/);
 const duplicate=researchDatasetFixture();duplicate.securities[0].actions.push(duplicate.securities[0].actions[0]);assert.throws(()=>normalize(duplicate),/Unverifiable corporate action/);
 const gap=researchDatasetFixture();gap.securities[0].bars.splice(208,1);assert.throws(()=>normalize(gap),/Missing bar for an eligible security/);
 const delisted=researchDatasetFixture();delisted.securities[0].delistedOn=delisted.sessions[209].date;delisted.securities[0].bars=delisted.securities[0].bars.slice(0,209);
 assert.throws(()=>simulatePortfolio({dataset:normalize(delisted),strategy:'trend'},money),/Held security has no executable or valuation bar/);
});
