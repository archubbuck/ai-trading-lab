import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryTransport} from '@accelerate/observability/logging';
import {operationalFlags,operationalLogger,healthReport,audited} from '../lib/operations.mjs';
import {migrationDb,runtimeDb} from '../lib/db.mjs';
test('safe feature defaults and production-only cron',()=>{
 assert.deepEqual(operationalFlags({}),{researchCron:false,marketCron:false,paperExecution:false,aiInference:false});
 const enabled={LAB_RESEARCH_CRON_ENABLED:'1',LAB_MARKET_CRON_ENABLED:'1'};
 assert.deepEqual(operationalFlags({...enabled,VERCEL_ENV:'preview'}),operationalFlags({}));
 assert.deepEqual(operationalFlags({...enabled,VERCEL_ENV:'production'}),{researchCron:true,marketCron:true,paperExecution:false,aiInference:false});
});
test('sensitive logging fields are redacted',()=>{const transport=createMemoryTransport(),log=operationalLogger([transport]);log.info('test',{database_url:'do-not-log',nested:{authorization:'do-not-log',secret:'do-not-log'},payload:'do-not-log'});assert.ok(!JSON.stringify(transport.entries).includes('do-not-log'))});
test('health response never exposes raw exceptions',async()=>{const result=await healthReport({query:async()=>{throw Error('secret-db-url')}},{});assert.equal(result.status,'unhealthy');assert.ok(!JSON.stringify(result).includes('secret-db-url'))});
test('audit wrapper adds correlation ID and sanitizes thrown failures',async()=>{const r=await audited('backtest.run',{local:true},async()=>{throw Error('private-token')},{db:null});assert.equal(r.status,503);assert.ok(r.headers.get('X-Request-Id'));assert.ok(!(await r.text()).includes('private-token'))});
test('hosted operations fail closed without audit database',async()=>{let executed=false;const r=await audited('batch.run',{id:'test'},async()=>{executed=true;return Response.json({ok:true})},{db:null});assert.equal(r.status,503);assert.equal(executed,false)});
test('preview and offline demo never open production connection',()=>{const keys=['VERCEL','VERCEL_ENV','LAB_LOCAL_DEMO','DATABASE_URL'];const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));try{process.env.DATABASE_URL='postgresql://invalid';process.env.VERCEL='1';process.env.VERCEL_ENV='preview';assert.equal(runtimeDb(),null);delete process.env.VERCEL;delete process.env.VERCEL_ENV;process.env.LAB_LOCAL_DEMO='1';assert.equal(runtimeDb(),null)}finally{for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]}}});
test('migration credentials are direct, operator-only and distinct from runtime',async()=>{
 const direct='postgresql://migrator:private@ep-test.neon.tech/app';
 const pooled='postgresql://migrator:private@ep-test-pooler.neon.tech/app';
 assert.throws(()=>migrationDb({VERCEL_ENV:'preview',DATABASE_URL_UNPOOLED:direct}),/operator environment/);
 assert.throws(()=>migrationDb({VERCEL:'1',VERCEL_ENV:'production',DATABASE_URL_UNPOOLED:direct}),/operator environment/);
 assert.throws(()=>migrationDb({DATABASE_URL_UNPOOLED:pooled}),/Direct migration connection/);
 assert.throws(()=>migrationDb({DATABASE_URL:pooled,DATABASE_URL_UNPOOLED:direct}),/distinct from the runtime role/);
 await migrationDb({DATABASE_URL:'postgresql://runtime@ep-test-pooler.neon.tech/app',DATABASE_URL_UNPOOLED:direct}).close();
});
