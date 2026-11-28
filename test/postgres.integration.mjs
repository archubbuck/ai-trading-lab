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

import {access} from '../lib/access.mjs';
import {saveBatch,listBatches} from '../lib/batch-store.mjs';
import {createPostgresScopedGrantStore} from '@accelerate/identity/authorization/postgres/scoped';
import {createScopedAuthorization} from '@accelerate/identity/authorization/scoped';
import {permissions} from '../lib/access.mjs';
test('tenant access, grant isolation, revoked verifier and scoped results',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
 await migrateLab(db);
 const tag=crypto.randomUUID(),a='a-'+tag,b='b-'+tag,u='user_u_'+tag,v='user_v_'+tag;
 await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[a,b]);
 await db.query('INSERT INTO accelerate_identities(id) VALUES ($1),($2)',[u,v]);
 await db.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES ($1,$2),($3,$4)',[a,u,b,v]);
 const grants=createPostgresScopedGrantStore(db);
 await grants.changeAssignment({action:'assign',actorId:'ci',assignment:{userId:u,roleId:'researcher',scope:{kind:'tenant',tenantId:a}}});
 await grants.changeAssignment({action:'assign',actorId:'ci',assignment:{userId:v,roleId:'viewer',scope:{kind:'tenant',tenantId:b}}});
 let revoked=false;
 const verify=async()=>revoked?null:u;
 const verifyOther=async()=>v;
 const env={NODE_ENV:'production',LAB_LOCAL_DEMO:'1',LAB_APP_URL:'https://lab.test'};
 const req=(method='GET',origin='https://lab.test')=>new Request('https://lab.test/api/batches',{method,headers:{origin}});
 assert.deepEqual(await access(req(),'backtests.run',{db,env,verify}),{id:u,tenantId:a});
 assert.equal(await access(req(),'backtests.run',{db,env,verify:verifyOther}),null);
 assert.equal(await access(req('POST','https://evil.test'),'backtests.run',{db,env,verify}),null);
 assert.equal(await access(req(),'research.read',{db,env,verify:async()=> 'user_unknown'}),null);
 const scoped=createScopedAuthorization({permissions,store:grants});
 assert.equal(await scoped.can({subject:{id:u,tenantId:a},scope:{kind:'tenant',tenantId:b}},'research.read'),false);
 const id=await saveBatch(db,{status:'complete',mode:'test',configuration:{tag}},a);
 assert.ok((await listBatches(db,a)).some(x=>x.id===id));
 assert.ok(!(await listBatches(db,b)).some(x=>x.id===id));
 revoked=true;
 assert.equal(await access(req(),'research.read',{db,env,verify}),null);
 await db.query('UPDATE lab_memberships SET active=false WHERE tenant_id=$1 AND identity_id=$2',[b,v]);
 assert.equal(await access(req(),'research.read',{db,env,verify:verifyOther}),null);
 }finally{await db.close()}
});

import {auditOperation} from '../lib/operations.mjs';
test('persistent audit events reject mutation',{skip:!process.env.TEST_DATABASE_URL},async()=>{const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));try{await migrateLab(db);const requestId=crypto.randomUUID();await auditOperation({db,subject:{id:'ci',tenantId:'ci'},action:'batch.run',outcome:'success',requestId});const r=await db.query("SELECT id,metadata FROM accelerate_audit_events WHERE metadata->>'requestId'=$1",[requestId]);assert.equal(r.rows.length,1);await assert.rejects(db.query('UPDATE accelerate_audit_events SET outcome=$1 WHERE id=$2',['failure',r.rows[0].id]),error=>error?.cause?.code==='P0001'&&/append-only/.test(error.cause.message));await assert.rejects(db.query('DELETE FROM accelerate_audit_events WHERE id=$1',[r.rows[0].id]),error=>error?.cause?.code==='P0001'&&/append-only/.test(error.cause.message));await assert.rejects(db.query('TRUNCATE accelerate_audit_events'),error=>error?.cause?.code==='P0001'&&/append-only/.test(error.cause.message))}finally{await db.close()}});

import {ensureStrategies,listStrategies,reviewStrategy} from '../lib/strategy-registry.mjs';
test('strategy versions are immutable and lifecycle reviews are tenant isolated',{skip:!process.env.TEST_DATABASE_URL},async()=>{const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));try{await migrateLab(db);await ensureStrategies(db);await ensureStrategies(db);const a='strategy-a-'+crypto.randomUUID(),b='strategy-b-'+crypto.randomUUID();await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1),($2,$2)',[a,b]);const spec=(await listStrategies(db,a)).find(x=>x.id==='momentum');assert.equal(spec.state,'candidate');assert.equal(spec.version,'1.0.0');const review={tenantId:a,actorId:'ci',id:spec.id,version:spec.version,evidence:'CI lifecycle fixture, not empirical evidence'};await assert.rejects(reviewStrategy(db,{...review,to:'approved'}),/Invalid strategy lifecycle/);assert.equal(await reviewStrategy(db,{...review,to:'validated'}),'validated');assert.equal(await reviewStrategy(db,{...review,to:'approved'}),'approved');assert.equal((await listStrategies(db,b)).find(x=>x.id===spec.id).state,'candidate');assert.equal((await listStrategies(db,a)).find(x=>x.id===spec.id).state,'approved');await assert.rejects(db.query('UPDATE lab_strategy_versions SET sha256=$1 WHERE id=$2',['invalid',spec.id]),error=>error?.cause?.code==='P0001'&&/append-only/.test(error.cause.message));assert.equal((await db.query('SELECT count(*)::int AS count FROM lab_strategy_review_events WHERE tenant_id=$1',[a])).rows[0].count,2)}finally{await db.close()}});

test('strategy reviewer permission is distinct and stale decisions are rejected',{skip:!process.env.TEST_DATABASE_URL},async()=>{const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));try{await migrateLab(db);const tag=crypto.randomUUID(),tenant='review-'+tag,u='user_reviewer_'+tag,v='user_researcher_'+tag;await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenant]);await db.query('INSERT INTO accelerate_identities(id) VALUES($1),($2)',[u,v]);await db.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2),($1,$3)',[tenant,u,v]);const grants=createPostgresScopedGrantStore(db);for(const [userId,roleId] of [[u,'strategy-reviewer'],[v,'researcher']])await grants.changeAssignment({action:'assign',actorId:'ci',assignment:{userId,roleId,scope:{kind:'tenant',tenantId:tenant}}});const req=new Request('https://lab.test/api/strategies',{method:'POST',headers:{origin:'https://lab.test'}}),env={NODE_ENV:'production',LAB_APP_URL:'https://lab.test'};assert.equal(await access(req,'research.review',{db,env,verify:async()=>v}),null);assert.equal(await access(req,'backtests.run',{db,env,verify:async()=>u}),null);assert.deepEqual(await access(req,'research.review',{db,env,verify:async()=>u}),{id:u,tenantId:tenant});const input={tenantId:tenant,actorId:u,id:'momentum',version:'1.0.0',from:'candidate',to:'validated',evidence:'CI fixture only'};await reviewStrategy(db,input);await assert.rejects(reviewStrategy(db,input),/Strategy review changed/)}finally{await db.close()}});

import {createPaperBook,setPaperHalt,reconcilePaperBook} from '../lib/paper-store.mjs';
import {proposeOrder,decideOrder,simulateApprovedOrder} from '../lib/paper-orders.mjs';
import {markPaperBook} from '../lib/paper-valuation.mjs';
test('paper orders serialize risk and fills, preserve receipts and isolate tenants',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:4}));
 try{
 await migrateLab(db);
 const tenant='paper-'+crypto.randomUUID(),other='other-'+crypto.randomUUID();
 await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1),($2,$2)',[tenant,other]);
 const now=new Date('2024-07-03T15:00:00Z'),book=await createPaperBook(db,{tenantId:tenant,name:'CI simulation',capital:'100000.00',now});
 const scope={tenantId:tenant,bookId:book.id};
 assert.equal(book.halted,true);
 await assert.rejects(reconcilePaperBook(db,{tenantId:other,bookId:book.id}),/Portfolio not found/);
 await db.query("INSERT INTO lab_market_sessions(session_date,open_at,close_at,source) VALUES('2024-07-03','2024-07-03T13:30:00Z','2024-07-03T17:00:00Z','CI fixture') ON CONFLICT DO NOTHING");
 assert.equal((await markPaperBook(db,{...scope,now,clock:()=>now,loadQuotes:async()=>({})})).marked,true);
 const order={id:'first',symbol:'AAPL',side:'buy',shares:70,limitPrice:'100.00'};
 await proposeOrder(db,{...scope,actorId:'proposer',order});
 await assert.rejects(decideOrder(db,{...scope,actorId:'proposer',id:order.id,decision:'approved',reason:'fixture'}),/Independent approval/);
 await decideOrder(db,{...scope,actorId:'reviewer',id:order.id,decision:'approved',reason:'fixture'});
 const quotes={AAPL:{price:'100.00',at:now.toISOString()}};
 const execute=id=>simulateApprovedOrder(db,{...scope,actorId:'operator',id,quotes,now});
 assert.equal((await execute('first')).reason,'HALTED');
 await setPaperHalt(db,{...scope,actorId:'reviewer',halted:false,reason:'CI only'});
 await proposeOrder(db,{...scope,actorId:'proposer',order:{...order,id:'second'}});
 await decideOrder(db,{...scope,actorId:'reviewer',id:'second',decision:'approved',reason:'fixture'});
 const outcomes=await Promise.all([execute('first'),execute('second')]);
 assert.equal(outcomes.filter(x=>x.state==='simulated').length,1);
 assert.equal(outcomes.filter(x=>x.reason==='POSITION_LIMIT').length,1);
 const winner=outcomes[0].state==='simulated'?'first':'second';
 assert.deepEqual(await execute(winner),outcomes.find(x=>x.state==='simulated'));
 const reconciliation=await reconcilePaperBook(db,scope);
 assert.equal(reconciliation.matched,true);assert.equal(reconciliation.cash,'93000.00');assert.equal(reconciliation.positions[0].shares,'70');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM lab_paper_fills WHERE book_id=$1',[book.id])).rows[0].n,1);
 await db.query("UPDATE lab_paper_positions SET shares=71 WHERE book_id=$1 AND symbol='AAPL'",[book.id]);
 const broken=await reconcilePaperBook(db,scope);assert.equal(broken.matched,false);assert.equal(broken.halted,true);
 }finally{await db.close()}
});
