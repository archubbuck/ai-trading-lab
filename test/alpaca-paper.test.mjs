import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaperBroker, paperClientOrderId, paperOrderPayload, PAPER_HOST, readPaperPreflight, resolvePaperAccountId, verifyPaperAccount } from '../lib/alpaca-paper.mjs';

const accountId='4a8b03dc-9c4c-4b69-94e5-3080490783a2';
const id='2bf16571-fc1e-4c37-9181-01f1a38b8dce';
const env={
 VERCEL_ENV:'production',LAB_EXTERNAL_PAPER_ENABLED:'1',LAB_PAPER_DIAGNOSTICS_ENABLED:'1',ALPACA_TRADING_BASE_URL:PAPER_HOST,
 ALPACA_API_KEY_ID:'fixture-key',ALPACA_API_SECRET_KEY:'fixture-secret',ALPACA_PAPER_ACCOUNT_ID:accountId
};
const account={id:accountId,status:'ACTIVE',trading_blocked:false,account_blocked:false,secretField:'never returned'};
const clientId=paperClientOrderId('book','order');
const terms={symbol:'AAPL',side:'buy',shares:2,limitPrice:'100.00'};
const raw={...paperOrderPayload(terms,clientId),id,status:'new',filled_qty:'0',limit_price:'100.0000',secretField:'never returned'};

test('paper broker requires explicit production opt-in, configured credentials and exact paper host',async()=>{
 const {LAB_EXTERNAL_PAPER_ENABLED,...disabled}=env;
 assert.throws(()=>createPaperBroker({env:disabled}),/disabled/);
 assert.throws(()=>createPaperBroker({env:{...env,VERCEL_ENV:'preview'}}),/disabled/);
 assert.throws(()=>createPaperBroker({env:{...env,ALPACA_TRADING_BASE_URL:'https://api.alpaca.markets'}}),/Paper-only/);
 assert.throws(()=>createPaperBroker({env:{...env,ALPACA_API_SECRET_KEY:'',ALPACA_PAPER_API_SECRET_KEY:'legacy'}}),/Dedicated/);
 const broker=createPaperBroker({env,transport:{send:()=>assert.fail('Unpersisted submissions must not contact the broker')}});
 await assert.rejects(broker.submit(terms,clientId),/idempotency/);
 assert.throws(()=>paperOrderPayload({...terms,symbol:'AAPL/../../'},clientId),/Invalid paper order/);
});

test('paper account and order snapshots are reduced to intended fields before use',async()=>{
 const transport={async send(req){
  assert.equal(req.method,'GET');
  assert.equal(req.headers['APCA-API-KEY-ID'],'fixture-key');
  assert.equal(req.headers['APCA-API-SECRET-KEY'],'fixture-secret');
  if (req.url==='/v2/account') return {status:200,body:account};
  assert.equal(new URL(req.url,PAPER_HOST).searchParams.get('client_order_id'),clientId);
  return {status:200,body:{...raw,status:'partially_filled',filled_qty:'1.25'}};
 }};
 const broker=createPaperBroker({env,transport});
 assert.deepEqual(await broker.account(),{id:accountId,status:'ACTIVE'});
 assert.deepEqual(await broker.lookup(clientId),{
  id,clientOrderId:clientId,symbol:'AAPL',side:'buy',quantity:'2',limitPrice:'100.00',status:'partially_filled',filledQuantity:'1.25'
 });
 const mismatch=createPaperBroker({env,transport:{send:async req=>{
  assert.equal(req.url,'/v2/account');
  return {status:200,body:{...account,id}};
 }}});
 await assert.rejects(mismatch.lookup(clientId),/verification failed/);
});

test('cancel acknowledges a pending request and recognizes a fill that wins the race',async()=>{
 let orderStatus='new';
 let deletes=0;
 const broker=createPaperBroker({env,transport:{async send(req){
  if (req.url==='/v2/account') return {status:200,body:account};
  if (req.method==='DELETE') {
   assert.equal(req.url,'/v2/orders/'+id);
   deletes++;
   orderStatus=deletes===1?'pending_cancel':'filled';
   return {status:deletes===1?204:422};
  }
  return {status:200,body:{...raw,status:orderStatus,filled_qty:orderStatus==='filled'?'2':'0'}};
 }}});
 assert.equal((await broker.cancel(clientId)).status,'requested');
 assert.equal((await broker.cancel(clientId)).status,'requested');
 assert.equal(deletes,1);
 orderStatus='new';
 const result=await broker.cancel(clientId);
 assert.equal(result.status,'observed');
 assert.equal(result.order.status,'filled');
 assert.equal(deletes,2);
});

test('account UUID lookup uses only the pinned paper account API and requires the configured account number',async()=>{
 const accountNumber='PA_TEST_123';
 const lookupEnv={...env,ALPACA_PAPER_ACCOUNT_ID:accountNumber};
 const response={...account,account_number:accountNumber};
 const transport={async send(req){
  assert.equal(req.method,'GET');
  assert.equal(req.url,'/v2/account');
  return {status:200,body:response};
 }};
 assert.equal(await resolvePaperAccountId({env:lookupEnv,transport}),accountId);
 assert.throws(()=>createPaperBroker({env:lookupEnv,transport}),/configuration required/);
 await assert.rejects(resolvePaperAccountId({env,transport}),/account number is required/);
 await assert.rejects(resolvePaperAccountId({env:{...lookupEnv,VERCEL_ENV:'preview'},transport}),/diagnostics disabled/);
 await assert.rejects(resolvePaperAccountId({
  env:{...lookupEnv,ALPACA_TRADING_BASE_URL:'https://api.alpaca.markets'},transport
 }),/Paper-only/);
 await assert.rejects(resolvePaperAccountId({
  env:{...lookupEnv,ALPACA_PAPER_ACCOUNT_ID:'PA_OTHER'},transport
 }),{code:'PAPER_ACCOUNT_MISMATCH'});
});

test('account diagnostics distinguish credential and broker failures without exposing provider details',async()=>{
 const lookupEnv={...env,ALPACA_PAPER_ACCOUNT_ID:'PA_FIXTURE'};
 const lookup=send=>resolvePaperAccountId({env:lookupEnv,transport:{send}});
 await assert.rejects(lookup(async()=>({
  status:401,headers:{'x-request-id':'request-123'},body:{message:'provider details'}
 })),error=>{
  assert.equal(error.code,'PAPER_CREDENTIALS_REJECTED');
  assert.equal(error.message,'Paper account verification failed');
  assert.deepEqual(error.broker,{status:401,requestId:'request-123'});
  return true;
 });
 await assert.rejects(lookup(async()=>({status:403,headers:{'x-request-id':'untrusted value!'}})),error=>{
  assert.deepEqual(error.broker,{status:403});
  return true;
 });
 await assert.rejects(lookup(async()=>({status:503})),{code:'PAPER_BROKER_RESPONSE_ERROR'});
 await assert.rejects(lookup(async()=>({status:200,body:{...account,trading_blocked:true}})),{code:'PAPER_ACCOUNT_RESTRICTED'});
 await assert.rejects(lookup(async()=>{throw Error('provider details')}),{
  code:'PAPER_BROKER_UNREACHABLE',message:'Paper account verification failed'
 });
});

test('operator diagnostics can verify a paper account while broker execution is disabled',async()=>{
 const readOnlyEnv={...env,LAB_EXTERNAL_PAPER_ENABLED:'0'};
 const transport={async send(req){
  assert.equal(req.method,'GET');
  assert.equal(req.url,'/v2/account');
  return {status:200,body:account};
 }};
 assert.deepEqual(await verifyPaperAccount({env:readOnlyEnv,transport}),{id:accountId,status:'ACTIVE'});
 assert.throws(()=>createPaperBroker({env:readOnlyEnv,transport}),/execution disabled/);
 await assert.rejects(verifyPaperAccount({
  env:{...env,LAB_PAPER_DIAGNOSTICS_ENABLED:'0'},transport
 }),/diagnostics disabled/);
 await assert.rejects(verifyPaperAccount({
  env:{...readOnlyEnv,VERCEL_ENV:'preview'},transport
 }),/diagnostics disabled/);
});

test('sandbox preflight is tenant-scoped and reads only the configured paper account and order counts',async()=>{
 const preflightEnv={...env,LAB_EXTERNAL_PAPER_ENABLED:'0',LAB_PAPER_PREFLIGHT_TENANT_ID:'trading-lab'};
 let positions=[];
 const paths=[];
 const transport={async send(req){
  assert.equal(req.method,'GET');
  paths.push(req.url);
  if(req.url==='/v2/account')return {status:200,body:{...account,cash:'100000.0000',currency:'USD'}};
  if(req.url==='/v2/positions')return {status:200,body:positions};
  return {status:200,body:[]};
 }};
 await assert.rejects(readPaperPreflight('other',{env:preflightEnv,transport}),/disabled for tenant/);
 assert.deepEqual(paths,[]);
 assert.deepEqual(await readPaperPreflight('trading-lab',{env:preflightEnv,transport}),{
  ready:true,cash:'100000.00',positionCount:0,openOrderCount:0
 });
 assert.deepEqual(paths,['/v2/account','/v2/positions','/v2/orders?status=open&limit=100']);
 positions=[{symbol:'AAPL',qty:'1',side:'long',asset_class:'us_equity'}];
 assert.deepEqual(await readPaperPreflight('trading-lab',{env:preflightEnv,transport}),{
  ready:false,cash:'100000.00',positionCount:1,openOrderCount:0
 });
});
