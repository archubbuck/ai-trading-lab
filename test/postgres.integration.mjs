import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {createPostgresDatabase} from '@accelerate/data/postgres';
import {migrateLab} from '../lib/migrations.mjs';
import {historicalDataset} from '../lib/datasets.mjs';
import {createRateLimiter} from '@accelerate/http/rate-limit';
import {createPostgresQuotaStore} from '@accelerate/http/rate-limit/postgres';
test('PostgreSQL migration, cache and shared quota integration',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  await migrateLab(db);assert.deepEqual(await migrateLab(db),[]);
  const q={symbol:'TEST',benchmark:'SPY',start:'2023-01-01',end:'2024-01-01'};
  const bars=Array.from({length:202},(_,i)=>({date:new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10),open:100,high:102,low:99,close:101,volume:1000}));
  const load=async()=>({source:'Alpaca',symbol:'TEST',benchmarkSymbol:'SPY',requestedStart:q.start,requestedEnd:q.end,feed:'iex',adjustment:'split',bars,benchmark:bars});
  const a=await historicalDataset(db,q,load);const b=await historicalDataset(db,q,()=>{throw Error('Cache miss')});assert.equal(a.datasetId,b.datasetId);assert.equal(b.cacheHit,true);
  const limiter=createRateLimiter(createPostgresQuotaStore(db));const demand={partition:'test:'+crypto.randomUUID(),rules:[{scope:'test',algorithm:'sliding-window',limit:2,periodMs:60000}]};const r=await Promise.all(Array.from({length:5},()=>limiter.consume(demand)));assert.equal(r.filter(x=>x.allowed).length,2);
 }finally{await db.close()}
});
