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

import {access,token,hashToken,sessionCookie} from '../lib/access.mjs';
import {issueSession} from '../lib/oidc.mjs';
import {saveBatch,listBatches} from '../lib/batch-store.mjs';
import {createPostgresSessionStore} from '@accelerate/identity/authentication/postgres';
import {createPostgresScopedGrantStore} from '@accelerate/identity/authorization/postgres/scoped';
import {createScopedAuthorization} from '@accelerate/identity/authorization/scoped';
import {permissions} from '../lib/access.mjs';
test('tenant access, grant isolation, session revocation and scoped results',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
 await migrateLab(db);
 const tag=crypto.randomUUID(),a='a-'+tag,b='b-'+tag,u='u-'+tag,v='v-'+tag;
 await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[a,b]);
 await db.query('INSERT INTO accelerate_identities(id) VALUES ($1),($2)',[u,v]);
 await db.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES ($1,$2),($3,$4)',[a,u,b,v]);
 const grants=createPostgresScopedGrantStore(db);
 await grants.changeAssignment({action:'assign',actorId:'ci',assignment:{userId:u,roleId:'researcher',scope:{kind:'tenant',tenantId:a}}});
 await grants.changeAssignment({action:'assign',actorId:'ci',assignment:{userId:v,roleId:'viewer',scope:{kind:'tenant',tenantId:b}}});
 const raw=await issueSession(db,u),other=await issueSession(db,v);
 const env={NODE_ENV:'production',LAB_LOCAL_DEMO:'1',LAB_APP_URL:'https://lab.test'};
 const req=(t,method='GET',origin='https://lab.test')=>new Request('https://lab.test/api/batches',{method,headers:{cookie:sessionCookie+'='+t,origin}});
 assert.deepEqual(await access(req(raw),'backtests.run',{db,env}),{id:u,tenantId:a});
 assert.equal(await access(req(other),'backtests.run',{db,env}),null);
 assert.equal(await access(req(raw,'POST','https://evil.test'),'backtests.run',{db,env}),null);
 assert.equal(await access(req(token()),'research.read',{db,env}),null);
 const scoped=createScopedAuthorization({permissions,store:grants});
 assert.equal(await scoped.can({subject:{id:u,tenantId:a},scope:{kind:'tenant',tenantId:b}},'research.read'),false);
 const id=await saveBatch(db,{status:'complete',mode:'test',configuration:{tag}},a);
 assert.ok((await listBatches(db,a)).some(x=>x.id===id));
 assert.ok(!(await listBatches(db,b)).some(x=>x.id===id));
 await createPostgresSessionStore(db).revoke(hashToken(raw));
 assert.equal(await access(req(raw),'research.read',{db,env}),null);
 await db.query('UPDATE lab_memberships SET active=false WHERE tenant_id=$1 AND identity_id=$2',[b,v]);
 assert.equal(await access(req(other),'research.read',{db,env}),null);
 }finally{await db.close()}
});
