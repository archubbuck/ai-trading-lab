import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeResearchDataset} from '../lib/research-universe.mjs';
import {evaluatePreparedPortfolio,freezePortfolio,portfolioRequest,replayPortfolio,runPortfolioStrategy} from '../lib/portfolio-run.mjs';
import {researchDatasetFixture} from './support/research-dataset.mjs';

const asOf=new Date('2025-01-01T00:00:00.000Z');
function datasetFixture(){
 const dataset=researchDatasetFixture();
 const first=dataset.sessions[0].date;
 dataset.securities=[{
  id:'issuer-a',listedOn:first,delistedOn:null,symbols:[{symbol:'AAA',from:first,knownOn:first}],
  membership:[{from:first,knownOn:first}],actions:[],
  bars:dataset.sessions.map(({date})=>({date,open:100,close:100,volume:10000}))
 }];
 return dataset;
}
const later=instant=>new Date(Date.parse(instant)+30*60*1000).toISOString();
const simulate=async(dataset,strategy)=>{
 const request=await portfolioRequest({dataset,strategies:[strategy],capital:100000,costBps:0},asOf);
 const prepared=freezePortfolio(request);
 return {prepared,...runPortfolioStrategy(prepared,strategy)};
};

test('filing input waits for reporting lag and uses only the available amendment',async()=>{
 const dataset=datasetFixture(),sessions=dataset.sessions;
 const [close200,close205]=[sessions[200].close,sessions[205].close];
 const initial={sourceRef:'sec:original-annual',periodEnd:'2022-12-31',periodKind:'annual',
  availableAt:later(close200),netIncomeUsd:10,totalAssetsUsd:100};
 const amended={...initial,sourceRef:'sec:amended-annual',availableAt:later(close205),netIncomeUsd:0};
 dataset.securities[0].filingFacts=[amended,initial];
 const {run,prepared}=await simulate(dataset,'filing-profitability');
 assert.deepEqual(run.trades.map(({side,date})=>({side,date})),[
  {side:'BUY',date:sessions[203].date},{side:'SELL',date:sessions[208].date}
 ]);
 assert.equal(run.orders[0].sourceRef,initial.sourceRef);
 assert.equal(run.trades[1].sourceRef,amended.sourceRef);
 assert.deepEqual(run.missingEvidence,['issuer-a']);
 const replay=replayPortfolio(await evaluatePreparedPortfolio(prepared));
 assert.deepEqual(runPortfolioStrategy(replay,'filing-profitability').run,run);
 const changed=structuredClone(dataset);
 changed.securities[0].filingFacts[0].netIncomeUsd=-1000;
 const comparison=(await simulate(changed,'filing-profitability')).run;
 assert.deepEqual(comparison.equity.slice(0,7),run.equity.slice(0,7));
});

test('an after-hours earnings release is actionable only after the next decision close',async()=>{
 const dataset=datasetFixture(),sessions=dataset.sessions;
 const release={sourceRef:'issuer:release-and-estimate',availableAt:later(sessions[200].close),
  estimateAt:sessions[199].close,estimatedEpsUsd:1.2,actualEpsUsd:1.25};
 dataset.securities[0].earningsReleases=[release];
 const {run}=await simulate(dataset,'earnings-release-drift');
 assert.deepEqual(run.trades.map(({side,date})=>({side,date})),[
  {side:'BUY',date:sessions[202].date},{side:'SELL',date:sessions[207].date}
 ]);
 assert.equal(run.orders[0].sourceRef,release.sourceRef);
 assert.deepEqual(run.missingEvidence,[]);
 dataset.securities[0].earningsReleases[0].estimateAt=sessions[201].close;
 assert.throws(()=>normalizeResearchDataset(dataset),/Invalid earnings release evidence/);
});

test('evidence-driven strategies fail closed without the required versioned inputs',async()=>{
 const dataset=datasetFixture();
 await assert.rejects(simulate(dataset,'filing-profitability'),/requires imported point-in-time evidence/);
 await assert.rejects(portfolioRequest({strategies:['earnings-release-drift'],symbols:['AAA'],benchmarkSymbol:'SPY',
  start:'2022-01-01',end:'2024-01-01',capital:100000,costBps:0},asOf),/requires imported point-in-time evidence/);
 dataset.securities[0].filingFacts=[{sourceRef:'unverifiable',periodEnd:'2022-12-31',periodKind:'annual',
  availableAt:'2026-01-01T00:00:00.000Z',netIncomeUsd:1,totalAssetsUsd:100}];
 assert.throws(()=>normalizeResearchDataset(dataset),/Invalid point-in-time evidence/);
});
