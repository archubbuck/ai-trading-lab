import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaperObserver,createPaperBroker,PAPER_HOST } from '../lib/alpaca-paper.mjs';
import { compareBrokerSnapshot } from '../lib/paper-broker-reconciliation.mjs';

const accountId='7223cb66-6519-4828-b1d2-7915d17c2a9a';
const env={VERCEL_ENV:'production',LAB_PAPER_RECONCILIATION_ENABLED:'1',ALPACA_TRADING_BASE_URL:PAPER_HOST,
 ALPACA_PAPER_API_KEY_ID:'fixture-key',ALPACA_PAPER_API_SECRET_KEY:'fixture-secret',ALPACA_PAPER_ACCOUNT_ID:accountId};
const internal={cash:'100.01',positions:[{symbol:'AAPL',shares:'2'}]};
const position={symbol:'AAPL',assetClass:'us_equity',qty:'2.000',side:'long'};
const snapshot={account:{id:accountId,cash:'100.0100',currency:'USD'},positions:[position],openOrderCount:0};

test('read-only host verifies the mapped account before fetching broker data',async()=>{
 let calls=0;
 const observer=createPaperObserver({env,transport:{async send(req){
  assert.equal(req.method,'GET');
  calls++;
  if(req.url==='/v2/account')return {status:200,body:{...snapshot.account,status:'ACTIVE',trading_blocked:false,account_blocked:false}};
  if(req.url==='/v2/positions')return {status:200,body:[{...position,asset_class:position.assetClass}]};
  return {status:200,body:[]};
 }}});
 assert.throws(()=>createPaperBroker({env}),/execution disabled/);
 assert.throws(()=>createPaperObserver({env:{...env,VERCEL_ENV:'preview'}}),/reconciliation disabled/);
 await assert.rejects(observer.snapshot('unexpected-account'),/differs/);
 assert.equal(calls,0);
 assert.deepEqual(Object.keys(observer).sort(),['account','snapshot']);
 assert.deepEqual(await observer.snapshot(accountId),snapshot);
 assert.equal(calls,3);
});

test('reconciliation handles decimal precision, unsupported holdings and open orders conservatively',()=>{
 assert.deepEqual(compareBrokerSnapshot(internal,snapshot,accountId),[]);
 assert.deepEqual(compareBrokerSnapshot(internal,{...snapshot,positions:[{...position,qty:'2.5'}]},accountId),['BROKER_HOLDINGS_UNSUPPORTED']);
 assert.deepEqual(compareBrokerSnapshot(internal,{...snapshot,positions:[position,position]},accountId),['BROKER_HOLDINGS_UNSUPPORTED']);
 assert.deepEqual(compareBrokerSnapshot(internal,{...snapshot,positions:[{...position,side:'short'}]},accountId),['BROKER_HOLDINGS_UNSUPPORTED']);
 assert.deepEqual(compareBrokerSnapshot(internal,{...snapshot,account:{...snapshot.account,cash:'100.011'}},accountId),['BROKER_CASH_UNSUPPORTED']);
 assert.deepEqual(compareBrokerSnapshot(internal,{...snapshot,positions:[],openOrderCount:1},accountId),['POSITIONS_MISMATCH','BROKER_OPEN_ORDERS_UNRECONCILED']);
});
