import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {createPostgresDatabase} from '@accelerate/data/postgres';
import {manifest,migrateLab,migrationStatus} from '../lib/migrations.mjs';
import {historicalDataset} from '../lib/datasets.mjs';
import {coverage,exchangeCalendar} from '../lib/exchange-calendar.mjs';
import {createRateLimiter} from '@accelerate/http/rate-limit';
import {createPostgresQuotaStore} from '@accelerate/http/rate-limit/postgres';
test('PostgreSQL migration, cache and shared quota integration',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  await migrateLab(db);assert.deepEqual(await migrateLab(db),[]);
  assert.deepEqual(await migrateLab(db,{dryRun:true}),[]);
  assert.deepEqual(await migrationStatus(db),{applied:manifest.length,pending:[],healthy:true});
  await assert.rejects(db.transaction(async tx=>{
   await tx.query("UPDATE accelerate_migrations SET checksum='invalid' WHERE id='lab-tenant-access/1'");
   await migrationStatus(tx);
  }),error=>/Changed migration: lab-tenant-access\/1/.test(error.message??'')||/Changed migration: lab-tenant-access\/1/.test(error.cause?.message??''));
  assert.equal((await migrationStatus(db)).healthy,true);
  const q={symbol:'T'+crypto.randomUUID().slice(0,8).toUpperCase(),benchmark:'SPY',start:'2023-01-01',end:'2024-01-01'};
  const bars=Array.from({length:202},(_,i)=>({date:new Date(Date.UTC(2023,0,i+1)).toISOString().slice(0,10),open:100,high:102,low:99,close:101,volume:1000}));
  const load=async()=>({source:'Alpaca',symbol:q.symbol,benchmarkSymbol:'SPY',requestedStart:q.start,requestedEnd:q.end,feed:'iex',adjustment:'split',bars,benchmark:bars});
  const a=await historicalDataset(db,q,load);const b=await historicalDataset(db,q,()=>{throw Error('Cache miss')});assert.equal(a.datasetId,b.datasetId);assert.equal(b.cacheHit,true);
  assert.deepEqual(b.bars,a.bars);
  assert.deepEqual(b.benchmark,a.benchmark);
  assert.equal(b.feed,'iex');
  assert.equal(b.adjustment,'split');
  const provenance=(await db.query('SELECT body FROM accelerate_provenance_artifacts WHERE scope=$1 AND artifact_id=$2 AND version=$3',['market-data','alpaca-dataset',a.datasetId])).rows[0].body;
  assert.equal(provenance.sha256,a.datasetId);
  assert.deepEqual(provenance.metadata,{feed:'iex',adjustment:'split',symbol:q.symbol,benchmark:q.benchmark,start:q.start,end:q.end});
  const observations=(await db.query('SELECT count(*)::int AS count FROM accelerate_observations WHERE scope=$1 AND series_id=$2',['market-data','iex:split:'+q.symbol+':'+a.datasetId])).rows[0].count;
  assert.equal(observations,bars.length);
  const refresh=new Date(Date.now()+2*86400000);
  const same=await historicalDataset(db,q,load,refresh);
  assert.equal(same.datasetId,a.datasetId);
  assert.equal(same.cacheHit,false);
  const count=(await db.query('SELECT count(*)::int AS count FROM lab_datasets WHERE id=$1',[a.datasetId])).rows[0].count;
  assert.equal(count,1);
  const limiter=createRateLimiter(createPostgresQuotaStore(db));const demand={partition:'test:'+crypto.randomUUID(),rules:[{scope:'test',algorithm:'sliding-window',limit:2,periodMs:60000}]};const r=await Promise.all(Array.from({length:5},()=>limiter.consume(demand)));assert.equal(r.filter(x=>x.allowed).length,2);
  const expected=['2024-07-02','2024-07-03','2024-07-05'];
  const sessions=await exchangeCalendar(db,'2024-07-02','2024-07-05',async()=>expected.map(date=>({date,open:'09:30',close:date==='2024-07-03'?'13:00':'16:00'})));
  assert.deepEqual(sessions.map(s=>s.date),expected);
  assert.deepEqual(coverage([{date:expected[0]},{date:expected[2]}],sessions).missing,[expected[1]]);
  assert.deepEqual(await exchangeCalendar(db,'2024-07-02','2024-07-05',async()=>assert.fail('Expected calendar cache hit')),sessions);
 }finally{await db.close()}
});

import {access} from '../lib/access.mjs';
import {seedRoleFixtures} from '../scripts/seed-role-fixtures.mjs';

async function fixtureActor(db,role,permission) {
 const req=new Request('https://lab.test/');
 const subject=await access(req,permission,{db,env:{},verify:async()=> 'user_fixture_'+role});
 assert.ok(subject,role+' must have '+permission);
 return subject;
}

async function denyFixtureActor(db,role,permission) {
 const req=new Request('https://lab.test/');
 assert.equal(await access(req,permission,{db,env:{},verify:async()=> 'user_fixture_'+role}),null);
}

import {saveBatch,listBatches,batchPage,getBatch} from '../lib/batch-store.mjs';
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
 const artifact={status:'partial',mode:'independent portfolios',configuration:{tag},cohorts:[[{run:{trades:[{shares:1}],equity:[{value:101}]}}]]};
 const partial=await saveBatch(db,artifact,a);
 await saveBatch(db,{...artifact,mode:'workflow-asset'},a);
 const independent=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  const first=await batchPage(independent,a,{limit:1});
  assert.equal(first.batches[0].id,partial);
  assert.equal(first.nextCursor,partial);
  const second=await batchPage(independent,a,{limit:1,cursor:partial});
  assert.equal(second.batches[0].id,id);
  assert.equal(second.nextCursor,null);
  assert.deepEqual((await batchPage(independent,a,{status:'partial'})).batches.map(row=>row.id),[partial]);
  assert.deepEqual(await getBatch(independent,a,partial),artifact);
  assert.equal(await getBatch(independent,b,partial),null);
  assert.deepEqual(await batchPage(independent,b,{cursor:partial}),{batches:[],nextCursor:null});
 }finally{await independent.close()}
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

import {createPaperBook,setPaperHalt,reconcilePaperBook,recordSimulatedFill,reversePaperFill} from '../lib/paper-store.mjs';
import {proposeFromPaperSignal,proposeOrder,decideOrder,simulateApprovedOrder} from '../lib/paper-orders.mjs';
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
 const quotes={AAPL:{price:'100.00',at:now.toISOString()}};
 const propose=(order,market=quotes)=>proposeOrder(db,{...scope,actorId:'proposer',order,quotes:market,now});
 assert.equal((await propose(order)).reason,'HALTED');
 await setPaperHalt(db,{...scope,actorId:'reviewer',halted:false,reason:'CI only'});
 assert.equal((await propose({...order,id:'stale'},{AAPL:{price:'100.00',at:'2024-07-03T14:55:00Z'}})).reason,'STALE_QUOTE');
 assert.equal((await propose({...order,id:'too-large',shares:101})).reason,'POSITION_LIMIT');
 assert.equal((await propose(order)).state,'proposed');
 await assert.rejects(decideOrder(db,{...scope,actorId:'proposer',id:order.id,decision:'approved',reason:'fixture'}),/Independent approval/);
 await decideOrder(db,{...scope,actorId:'reviewer',id:order.id,decision:'approved',reason:'fixture'});
 await assert.rejects(decideOrder(db,{...scope,actorId:'proposer',id:order.id,decision:'approved',reason:'retry'}),/Independent approval/);
 const execute=id=>simulateApprovedOrder(db,{...scope,actorId:'operator',id,quotes,now});
 await setPaperHalt(db,{...scope,actorId:'reviewer',halted:true,reason:'CI halt'});
 assert.equal((await execute('first')).reason,'HALTED');
 await setPaperHalt(db,{...scope,actorId:'reviewer',halted:false,reason:'CI only'});
 await propose({...order,id:'second'});
 await decideOrder(db,{...scope,actorId:'reviewer',id:'second',decision:'approved',reason:'fixture'});
 const outcomes=await Promise.all([execute('first'),execute('second')]);
 assert.equal(outcomes.filter(x=>x.state==='simulated').length,1);
 assert.equal(outcomes.filter(x=>x.reason==='POSITION_LIMIT').length,1);
 const winner=outcomes[0].state==='simulated'?'first':'second';
 assert.deepEqual(await execute(winner),outcomes.find(x=>x.state==='simulated'));
 const reconciliation=await reconcilePaperBook(db,scope);
 assert.equal(reconciliation.matched,true);assert.equal(reconciliation.cash,'93000.00');assert.equal(reconciliation.positions[0].shares,'70');
 assert.equal((await db.query('SELECT count(*)::int AS n FROM lab_paper_fills WHERE book_id=$1',[book.id])).rows[0].n,1);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM lab_paper_orders WHERE book_id=$1 AND id IN ('stale','too-large')",[book.id])).rows[0].n,0);
 await db.query("UPDATE lab_paper_positions SET shares=71 WHERE book_id=$1 AND symbol='AAPL'",[book.id]);
 const broken=await reconcilePaperBook(db,scope);assert.equal(broken.matched,false);assert.equal(broken.halted,true);
 }finally{await db.close()}
});

test('reversals offset the newest active fill once and restore exact cash and basis',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:4}));
 try{
  await migrateLab(db);
  const tenantId='reversal-'+crypto.randomUUID();
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenantId]);
  const book=await createPaperBook(db,{tenantId,name:'Reversal fixture',capital:'10000.00',now:new Date('2024-07-03T14:00:00Z')});
  const scope={tenantId,bookId:book.id,actorId:'reviewer',reason:'Fixture correction'};
  await setPaperHalt(db,{...scope,halted:false});
  await recordSimulatedFill(db,{...scope,fill:{id:'buy',symbol:'AAPL',side:'buy',shares:10,price:'100.00',fee:'1.00',effectiveAt:'2024-07-03T15:00:00.000Z'}});
  await recordSimulatedFill(db,{...scope,fill:{id:'sell',symbol:'AAPL',side:'sell',shares:5,price:'120.00',fee:'1.00',effectiveAt:'2024-07-03T15:01:00.000Z'}});
  const now=new Date('2024-07-03T15:02:00Z');
  const reverse=fillId=>reversePaperFill(db,{...scope,fillId,now});
  await assert.rejects(reverse('sell'),/Halt the portfolio/);
  await setPaperHalt(db,{...scope,halted:true});
  await assert.rejects(reverse('buy'),/latest active fill/);
  await assert.rejects(reversePaperFill(db,{...scope,tenantId:'another-tenant',fillId:'sell',now}),/Portfolio not found/);
  const results=await Promise.all([reverse('sell'),reverse('sell')]);
  assert.deepEqual(results,[{id:'reverse:sell',fillId:'sell'},{id:'reverse:sell',fillId:'sell'}]);
  const restored=await reconcilePaperBook(db,scope);
  assert.equal(restored.cash,'8999.00');
  assert.equal(restored.positions[0].actual,'1001.00');
  assert.equal(restored.positions[0].shares,'10');
  assert.ok(restored.matched&&restored.halted);
  await reverse('buy');
  assert.equal((await reconcilePaperBook(db,scope)).cash,'10000.00');
  const count=(await db.query('SELECT count(*)::int AS n FROM accelerate_ledger_journals WHERE book=$1 AND reversal_of IS NOT NULL',[book.id])).rows[0].n;
  assert.equal(count,2);
 }finally{await db.close()}
});

import {providerGuard,withMarketLease} from '../lib/market-coordination.mjs';
test('independent database pools share provider quota, deduplicate datasets and recover circuit after cooldown',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const a=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const b=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
 await migrateLab(a);const tag=crypto.randomUUID(),provider='ci-'+tag;
 const query={symbol:'T'+tag.slice(0,8).toUpperCase(),benchmark:'SPY',start:'2022-01-01',end:'2023-01-01'};
 const bars=Array.from({length:202},(_,i)=>({date:new Date(Date.parse(query.start)+i*86400000).toISOString().slice(0,10),open:100,high:102,low:99,close:101,volume:1000}));
 let loads=0;const loader=async()=>{loads++;await new Promise(r=>setTimeout(r,100));return {symbol:query.symbol,benchmarkSymbol:query.benchmark,requestedStart:query.start,requestedEnd:query.end,feed:'iex',adjustment:'split',bars,benchmark:bars}};
 const results=await Promise.all([historicalDataset(a,query,loader),historicalDataset(b,query,loader)]);
 assert.equal(loads,1);assert.equal(results[0].datasetId,results[1].datasetId);
 const demand={partition:provider,rules:[{scope:'test',algorithm:'sliding-window',limit:2,periodMs:60000}]};
 const limiters=[a,b].map(db=>createRateLimiter(createPostgresQuotaStore(db)));
 const permits=await Promise.all(Array.from({length:6},(_,i)=>limiters[i%2].consume(demand)));
 assert.equal(permits.filter(x=>x.allowed).length,2);
 let calls=0;const rateLimited=Object.assign(Error('rate limited'),{rateLimited:true});
 await assert.rejects(providerGuard(a,provider,async()=>{calls++;throw rateLimited}),/rate limited/);
 await assert.rejects(providerGuard(b,provider,async()=>{calls++;return 'unexpected'}),/temporarily unavailable/);
 assert.equal(calls,1);
 await a.query("UPDATE lab_provider_health SET open_until=clock_timestamp()-interval '1 second' WHERE provider=$1",[provider]);
 assert.equal(await providerGuard(b,provider,async()=>{calls++;return 'recovered'}),'recovered');
 assert.equal(calls,2);
 const health=(await a.query('SELECT failures,open_until FROM lab_provider_health WHERE provider=$1',[provider])).rows[0];assert.equal(health.failures,0);assert.equal(health.open_until,null);
 await a.query("INSERT INTO lab_market_leases(key,owner,expires_at) VALUES($1,'crashed',clock_timestamp()-interval '1 second')",[provider]);
 assert.equal(await withMarketLease(b,provider,async()=>42),42);
 assert.equal((await a.query('SELECT owner FROM lab_market_leases WHERE key=$1',[provider])).rows.length,0);
 }finally{await Promise.all([a.close(),b.close()])}
});

import {syncMarket} from '../lib/market-sync.mjs';
test('market worker retries gaps, advances both watched symbols and never duplicates bars',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const first='T'+crypto.randomUUID().slice(0,8).toUpperCase();
 const second='U'+crypto.randomUUID().slice(0,8).toUpperCase();
 try{
  await migrateLab(db);
  await db.query("INSERT INTO lab_market_watch(symbol,last_session) VALUES($1,'2023-12-29'),($2,'2023-12-29')",[first,second]);
  const days=['2024-01-02','2024-01-03','2024-01-04'];
  let incomplete=true,requests=0;
  const now=new Date('2024-01-05T16:00:00Z');
  const loadCalendar=async()=>days.map(date=>({date,open:'09:30',close:'16:00'}));
  const loadBars=async({symbol,end})=>{
   requests++;
   assert.equal(end,days.at(-1));
   return {symbol,feed:'iex',adjustment:'split',bars:(incomplete&&symbol===second?days.slice(0,2):days).map(date=>({date,open:100,high:102,low:99,close:101,volume:1000}))};
  };
  const options={now,loadCalendar,loadBars};
  const failed=await syncMarket(db,options);
  assert.deepEqual(failed,{workflowId:'market-ingestion-2024-01-05',status:'running',failures:[{symbol:second,reason:'INCOMPLETE_COVERAGE'}]});
  const issue=await db.query('SELECT last_error,last_session::text FROM lab_market_watch WHERE symbol=$1',[second]);
  assert.deepEqual(issue.rows,[{last_error:'INCOMPLETE_COVERAGE',last_session:'2023-12-29'}]);
  const {createPostgresWorkflowStore}=await import('@accelerate/messaging/workflows/postgres');
  const worker=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
  try{
   assert.equal((await syncMarket(worker,options)).status,'running');
   assert.equal(requests,2);
   // Move the persisted retry clock forward without sleeping in CI.
   await createPostgresWorkflowStore(worker).update(failed.workflowId,(state,now)=>{
    const step=Object.values(state.steps)[0];
    assert.equal(step.phase,'ready');
    step.at=now;
   });
   incomplete=false;
   const resumed=await syncMarket(worker,{...options,now:new Date('2024-01-06T16:00:00Z'),resumeOnly:true});
   assert.deepEqual(resumed,{workflowId:failed.workflowId,status:'completed',failures:[]});
  }finally{await worker.close();}
  assert.equal((await db.query('SELECT last_error FROM lab_market_watch WHERE symbol=$1',[second])).rows[0].last_error,null);
  assert.equal((await syncMarket(db,options)).status,'completed');
  assert.equal(requests,3);
  const rows=(await db.query("SELECT symbol,count(*)::int AS bars,max(session_date)::text AS last FROM lab_daily_bars WHERE symbol IN ($1,$2) GROUP BY symbol ORDER BY symbol",[first,second])).rows;
  assert.deepEqual(rows,[{symbol:first,bars:3,last:'2024-01-04'},{symbol:second,bars:3,last:'2024-01-04'}]);
 }finally{
  try{
   await db.query('DELETE FROM lab_daily_bars WHERE symbol IN ($1,$2)',[first,second]);
   await db.query('DELETE FROM lab_market_watch WHERE symbol IN ($1,$2)',[first,second]);
  }finally{await db.close()}
 }
});

import {portfolioValuations,quoteSnapshotStatus} from '../lib/paper-insights.mjs';
test('persisted paper valuations isolate tenants and mark stale or changed holdings',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  await migrateLab(db);
  const tenantId='equity-'+crypto.randomUUID();
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenantId]);
  await db.query("INSERT INTO lab_market_sessions(session_date,open_at,close_at,source) VALUES('2024-07-03','2024-07-03T13:30:00Z','2024-07-03T17:00:00Z','CI fixture') ON CONFLICT DO NOTHING");
  const book=await createPaperBook(db,{tenantId,name:'Equity fixture',capital:'10000.00',now:new Date('2024-07-03T14:00:00Z')});
  const scope={tenantId,bookId:book.id};
  await setPaperHalt(db,{...scope,actorId:'operator',halted:false,reason:'Fixture'});
  await recordSimulatedFill(db,{...scope,fill:{id:'sample',symbol:'AAPL',side:'buy',shares:10,price:'100.00',effectiveAt:'2024-07-03T14:10:00.000Z'}});
  const now=new Date('2024-07-03T15:00:00Z');
  const quotes={AAPL:{price:'110.00',at:now.toISOString()},SPY:{price:'450.00',at:now.toISOString()}};
  const options={...scope,now,clock:()=>now,loadQuotes:async()=>quotes};
  assert.equal((await markPaperBook(db,options)).equity,'10100.00');
  assert.equal((await markPaperBook(db,options)).reason,'DUPLICATE_VALUATION');
  const rows=await portfolioValuations(db,scope);
  assert.equal(rows.length,1);
  const [point]=rows;
  assert.equal(point.cash_minor,'900000');
  assert.equal(point.benchmark_minor,'45000');
  assert.deepEqual(point.positions,[{symbol:'AAPL',shares:'10',valueMinor:'110000',quoteAt:now.toISOString()}]);
  assert.equal(quoteSnapshotStatus(point,'900000',[{symbol:'AAPL',shares:'10'}],now),'current');
  assert.equal(quoteSnapshotStatus(point,'900000',[{symbol:'AAPL',shares:'10'}],new Date('2024-07-03T15:02:00Z')),'stale');
  assert.equal(quoteSnapshotStatus(point,'900000',[{symbol:'AAPL',shares:'11'}],now),'holdings-changed');
  assert.deepEqual(await portfolioValuations(db,{...scope,tenantId:'another-tenant'}),[]);
  await assert.rejects(db.query('UPDATE lab_paper_valuations SET cash_minor=1 WHERE book_id=$1',[book.id]),error=>error.cause?.code==='P0001');
 }finally{await db.close()}
});

import {researchDatasetFixture} from './support/research-dataset.mjs';
import {normalizeResearchDataset} from '../lib/research-universe.mjs';
import {simulatePortfolio} from '../lib/portfolio-engine.mjs';
import {money as portfolioMoney} from '../lib/sdk.mjs';

test('tenant-scoped raw research exports replay holdings and corporate actions exactly',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  await migrateLab(db);
  const tenant='point-in-time-'+crypto.randomUUID();
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenant]);
  const dataset=normalizeResearchDataset(researchDatasetFixture(),'2025-01-01');
  const configuration={strategy:'trend',execution:{commission:1,participation:.1}};
  const run=simulatePortfolio({...configuration,dataset},portfolioMoney);
  const id=await saveBatch(db,{mode:'shared capital',status:'complete',dataset,configuration,run},tenant);
  const exported=await getBatch(db,tenant,id);
  assert.deepEqual(simulatePortfolio({...exported.configuration,dataset:exported.dataset},portfolioMoney),exported.run);
  assert.equal(await getBatch(db,'other-tenant',id),null);
 }finally{await db.close()}
});

import {definePortfolioExperiment,evaluatePortfolioExperiment} from '../lib/portfolio-experiment.mjs';
import {digest as experimentDigest} from '../lib/datasets.mjs';
test('failed experiments retain reproducibility metadata and tenant-scoped provenance',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  await migrateLab(db);
  const tenant='experiment-'+crypto.randomUUID();
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenant]);
  const dataset=normalizeResearchDataset(researchDatasetFixture(),'2025-01-01');
  const seed=42,codeVersion='portfolio-engine-0.11.0',configuration={strategies:['trend'],seed};
  const spec=await definePortfolioExperiment(configuration,dataset,{seed,codeVersion});
  const {results,...experiment}=evaluatePortfolioExperiment([{dataset,benchmark:dataset.benchmark,strategy:'trend'}],spec,{money:portfolioMoney,seed});
  assert.equal(experiment.status,'failed');
  const saved={status:'failed',mode:'shared capital',dataset,configuration,experiment,results};
  const id=await saveBatch(db,saved,tenant);
  assert.equal(await saveBatch(db,saved,tenant),id);
  const artifact=await getBatch(db,tenant,id);
  assert.equal(artifact.experiment.spec.datasets[0].version,await experimentDigest(dataset));
  assert.equal(await getBatch(db,'other-tenant',id),null);
  const scope='portfolio-experiment:'+await experimentDigest(tenant);
  const refs=(await db.query("SELECT body FROM accelerate_provenance_artifacts WHERE scope=$1 AND artifact_id='portfolio-experiment' AND version=$2",[scope,id])).rows;
  assert.equal(refs.length,1);
  assert.equal(refs[0].body.sha256,id);
  assert.equal(refs[0].body.metadata.status,'failed');
  assert.equal(refs[0].body.metadata.inputVersion,spec.datasets[0].version);
 }finally{await db.close()}
});

import {advanceResearchJob,researchRunner,submitResearchJob,terminal} from '../lib/research-workflows.mjs';

test('durable portfolio jobs overlap two workers, resume and replay pinned provider snapshots',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const first=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:4}));
 const second=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:4}));
 try{
  await migrateLab(first);
  const tenantId='durable-'+crypto.randomUUID(),id='user_'+crypto.randomUUID();
  await first.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenantId]);
  await first.query('INSERT INTO accelerate_identities(id) VALUES($1)',[id]);
  const subject={tenantId,id};
  const request={kind:'portfolio',requestId:crypto.randomUUID(),symbols:['AAPL','MSFT'],strategies:['trend','sma-cross'],
   benchmarkSymbol:'SPY',start:'2023-01-02',end:'2023-12-29',capital:100000,costBps:10};
  const queued=await submitResearchJob(first,subject,request);
  assert.equal(queued.kind,'portfolio');
  assert.equal((await submitResearchJob(first,subject,request)).id,queued.id);
  await assert.rejects(submitResearchJob(first,subject,{...request,capital:200000}),/Conflicting workflow start/);
  const raw=await researchRunner(first).inspect(queued.id);
  assert.ok(JSON.stringify(raw.input).length<200);
  assert.equal(await getBatch(first,tenantId,raw.input.inputId),null);

  const fixture=researchDatasetFixture();
  let active=0,limit=0,requests=0;
  let release;
  const started=new Promise(resolve=>{release=resolve});
  const load=async query=>{
   requests++;
   active++;limit=Math.max(limit,active);
   if(active===2)release();
   let timer;
   try{await Promise.race([started,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Workers did not overlap')),2000)})]);}
   finally{clearTimeout(timer);active--}
   return {symbol:query.symbol,benchmarkSymbol:query.benchmarkSymbol,datasetId:'source-'+query.symbol,
    benchmark:fixture.benchmark,bars:fixture.securities[0].bars};
  };
  const one=researchRunner(first,{load}),two=researchRunner(second,{load});
  await Promise.all([one.tick(queued.id),two.tick(queued.id)]);
  assert.equal(limit,2);
  async function drain(runner,jobId){
   for(let i=0;i<15;i++){
    const state=await runner.inspect(jobId);
    if(terminal(state.status))return state;
    await advanceResearchJob(runner,jobId);
   }
   assert.fail('Workflow did not reach a terminal state');
  }
  const resumed=await drain(two,queued.id);
  assert.equal(resumed.status,'completed');
  assert.equal(requests,2);
  const saved=await getBatch(second,tenantId,resumed.output.id);
  assert.equal(saved.results.length,2);
  assert.deepEqual(saved.datasetIds,{AAPL:'source-AAPL',MSFT:'source-MSFT'});
  assert.deepEqual((await batchPage(second,tenantId,{mode:'durable shared capital'})).batches.map(batch=>batch.id),[resumed.output.id]);
  assert.equal(await getBatch(second,'other-tenant',resumed.output.id),null);
  assert.equal(await submitResearchJob(second,{tenantId:'other-tenant',id},{kind:'portfolio',requestId:crypto.randomUUID(),replayId:resumed.output.id}),null);
  const replay=await submitResearchJob(second,subject,{kind:'portfolio',requestId:crypto.randomUUID(),replayId:resumed.output.id});
  const replayed=await drain(researchRunner(first,{load:async()=>assert.fail('Replay must not use current provider data')}),replay.id);
  assert.equal(replayed.status,'completed');
  const replayedResult=await getBatch(first,tenantId,replayed.output.id);
  assert.equal(replayedResult.replayOf,resumed.output.id);
  assert.deepEqual(replayedResult.results,saved.results);
  assert.deepEqual(replayedResult.marketInput,saved.marketInput);
  const independent=await submitResearchJob(first,subject,{...request,kind:'independent',requestId:crypto.randomUUID(),
   symbols:['AAPL'],strategies:['trend']});
  assert.equal(independent.kind,'independent');
  const oldPath=await drain(two,independent.id);
  assert.equal(oldPath.status,'completed');
  assert.equal((await getBatch(second,tenantId,oldPath.output.id)).mode,'durable independent portfolios');
 }finally{await Promise.all([first.close(),second.close()])}
});

test('an assembled portfolio result stays private when its job is cancelled before completion',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,max:4}));
 try{
  await migrateLab(db);
  const tenantId='cancel-'+crypto.randomUUID(),id='user_'+crypto.randomUUID();
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES($1)',[id]);
  const queued=await submitResearchJob(db,{tenantId,id},{kind:'portfolio',requestId:crypto.randomUUID(),
   dataset:researchDatasetFixture(),strategies:['trend']});
  const runner=researchRunner(db,{load:async()=>assert.fail('Import must not fetch data')});
  for(let step=0;step<5;step++)assert.equal(await runner.tick(queued.id),true);
  const state=await runner.inspect(queued.id);
  assert.equal(state.status,'running');
  const assemble=state.plan.nodes.find(node=>node.step.id==='assemble');
  const artifactId=state.steps[assemble.path].output.id;
  assert.equal(await getBatch(db,tenantId,artifactId),null);
  assert.deepEqual(await batchPage(db,tenantId),{batches:[],nextCursor:null});
  assert.equal(await runner.cancel(queued.id),true);
  await runner.tick(queued.id);
  assert.equal((await runner.inspect(queued.id)).status,'cancelled');
  assert.equal(await getBatch(db,tenantId,artifactId),null);
 }finally{await db.close()}
});

import { changeWatchlist, marketBrief, readWatchlist, watchlistLimit } from '../lib/market-watch.mjs';

test('market watch isolates memberships and bounds concurrent additions',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const otherDb=createPostgresDatabase(new pg.Pool({connectionString}));
 const suffix=crypto.randomUUID();
 const owner={tenantId:'market-'+suffix,id:'owner-'+suffix};
 const peer={tenantId:owner.tenantId,id:'peer-'+suffix};
 const otherTenant={tenantId:'other-'+suffix,id:owner.id};
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[owner.tenantId,otherTenant.tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES($1),($2)',[owner.id,peer.id]);
  await db.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2),($1,$3),($4,$2)',[owner.tenantId,owner.id,peer.id,otherTenant.tenantId]);
  for(let i=0;i<watchlistLimit-1;i++)await changeWatchlist(db,owner,'TEST'+i,'add');
  const last=await Promise.all([changeWatchlist(db,owner,'AAPL','add'),changeWatchlist(otherDb,owner,'SPY','add')]);
  assert.equal(last.filter(Boolean).length,1);
  const symbols=await readWatchlist(db,owner);
  assert.equal(symbols.length,watchlistLimit);
  assert.deepEqual(await changeWatchlist(db,owner,symbols.at(-1),'add'),symbols);
  assert.deepEqual(await readWatchlist(db,peer),[]);
  assert.deepEqual(await readWatchlist(db,otherTenant),[]);
  assert.deepEqual(await changeWatchlist(db,peer,'AAPL','remove'),[]);
  assert.equal((await changeWatchlist(db,owner,symbols.at(-1),'remove')).length,watchlistLimit-1);

  const loadAsset=async symbol=>({symbol,class:'us_equity',status:'active',tradable:true,exchange:'NASDAQ'});
  const loadCalendar=async()=>['2040-08-20','2040-08-21','2040-08-22'].map(date=>({date,open:'09:30',close:'16:00'}));
  const loadBars=async query=>{
   assert.equal(query.end,'2040-08-22');
   return {symbol:'AAPL',feed:'iex',adjustment:'split',bars:[{date:'2040-08-21',close:100},{date:'2040-08-23',close:999}]};
  };
  const brief=await marketBrief(db,'AAPL',{now:new Date('2040-08-23T13:00:00Z'),loadAsset,loadCalendar,loadBars});
  assert.equal(brief.priceStatus,'stale');
  assert.deepEqual(brief.latest,{close:100,session:'2040-08-21',asOf:'2040-08-21T20:00:00.000Z'});
  assert.deepEqual(brief.series,[{date:'2040-08-21',close:100}]);
  assert.deepEqual(brief.coverage.missing,['2040-08-20','2040-08-22']);
  assert.equal(await marketBrief(db,'AAPL',{loadAsset:async()=>({...(await loadAsset('AAPL')),exchange:'OTC'}),loadBars:()=>assert.fail()}),null);
 }finally{
  await Promise.all([db.close(),otherDb.close()]);
 }
});

import { getResearchSource, importResearchSource, listResearchSources, searchResearchSources } from '../lib/research-sources.mjs';
import { artifactSha256 } from '@accelerate/data/provenance';

test('permitted source imports deduplicate concurrently and retain versions and scoped passage provenance',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const secondPool=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const tenantId='docs-'+crypto.randomUUID();
 const owner={tenantId,id:'reviewer'};
 const outsider={tenantId:'outside-'+crypto.randomUUID(),id:owner.id};
 const text='<script>throw new Error("never execute")</script>\r\nThe wind forecast was updated.\r\n'+'historical '.repeat(200);
 const input={title:'Weather field notes',url:'https://example.com/field-notes#intro',category:'academic',permitted:true,text};
 const clock=()=>new Date('2026-01-01T13:00:00.000Z');
 try{
  await migrateLab(db);
  await assert.rejects(importResearchSource(db,owner,{...input,permitted:false}),/permitted-use/);
  await assert.rejects(importResearchSource(db,owner,{...input,url:'https://user:pass@example.com'}),/canonical HTTPS/);
  await assert.rejects(importResearchSource(db,owner,{...input,text:'\u0001'}),/no searchable text/);
  const [first,replay]=await Promise.all([
   importResearchSource(db,owner,input,{clock}),
   importResearchSource(secondPool,owner,{...input,url:'https://example.com/field-notes'},{clock})
  ]);
  assert.deepEqual(first,replay);
  assert.equal(first.rawSha256,await artifactSha256(new TextEncoder().encode(text)));
  assert.equal(first.retrievedAt,clock().toISOString());
  assert.ok(first.passageCount>1);
  const revised=await importResearchSource(db,owner,{...input,text:'The revised wind forecast adjusted the totals.'},{clock});
  assert.equal(first.sourceId,revised.sourceId);
  assert.notEqual(first.id,revised.id);
  assert.notEqual(first.sourceVersion,revised.sourceVersion);
  assert.equal((await listResearchSources(db,owner)).length,2);
  const doc=await getResearchSource(db,owner,first.id);
  const normalized=doc.passages.map(chunk=>chunk.text).join('');
  assert.equal(normalized,text.replaceAll('\r\n','\n').trim());
  assert.equal(doc.textSha256,await artifactSha256(normalized));
  for(const passage of doc.passages)assert.equal(normalized.slice(passage.start,passage.end),passage.text);
  const result=await searchResearchSources(db,owner,'wind forecast','academic');
  assert.ok(result.hits.some(({passage})=>passage.source.id==='document:'+first.id && passage.text.includes('<script>')));
  assert.deepEqual((await searchResearchSources(db,owner,'wind forecast','news')).hits,[]);
  assert.deepEqual((await searchResearchSources(db,outsider,'wind forecast')).hits,[]);
  assert.deepEqual(await listResearchSources(db,outsider),[]);
  assert.equal(await getResearchSource(db,outsider,first.id),null);
  const scope='research:'+await artifactSha256(tenantId);
  const {rows}=await db.query(`SELECT
    (SELECT count(*)::int FROM lab_research_source_objects WHERE scope=$1) raw,
    (SELECT count(*)::int FROM accelerate_provenance_artifacts WHERE scope=$1) artifacts,
    (SELECT count(*)::int FROM accelerate_provenance_transformations WHERE scope=$1) transformations`,[scope]);
  assert.deepEqual(rows,[{raw:2,artifacts:4,transformations:2}]);
 }finally{
  await Promise.all([db.close(),secondPool.close()]);
 }
});

import { createPostgresUsageBudgetStore } from '@accelerate/ai/usage/postgres';
import { budgetedDraftGateway, draftBudgetScope, generateResearchDraft, monthlyDraftBudgetId } from '../lib/research-ai.mjs';

test('concurrent research budget reservations fail closed and repair attempts are billed independently',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const other=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const store=createPostgresUsageBudgetStore(db);
 const price={provider:'fixture',model:'fixture',version:'1',inputMicrosPerMillion:1000000n,outputMicrosPerMillion:1000000n};
 const subject={tenantId:'ai-'+crypto.randomUUID(),id:'reviewer'};
 const prefix=subject.tenantId;
 const request={model:'research-draft',messages:[{role:'system',content:'fixture'}],maxOutputTokens:512};
 let enter;
 let release;
 const called=new Promise(resolve=>{enter=resolve});
 const hold=new Promise(resolve=>{release=resolve});
 let calls=0;
 const now=()=>new Date('2041-01-02T00:00:00Z');
 const attempt=(backend,id,provider,current=now)=>budgetedDraftGateway({provider,store:backend,price,runId:prefix+id,now:current}).generate(request);
 const define=(month,limitMicros)=>store.defineBudget({id:monthlyDraftBudgetId(new Date(`2041-${month}-01`)),scope:draftBudgetScope,startsAt:new Date(`2041-${month}-01`),endsAt:new Date(`2041-0${Number(month)+1}-01`),limitMicros});
 try{
  await migrateLab(db);
  const provider={async generate(){calls++;enter();await hold;return {content:'{}',usage:{inputTokens:100,outputTokens:20}}}};
  await assert.rejects(attempt(store,'unconfigured',provider),{code:'BUDGET_EXHAUSTED'});
  assert.equal(calls,0);
  const capacity=BigInt(1024+Buffer.byteLength(JSON.stringify(request.messages)));
  await define('01',capacity);
  const first=attempt(store,'first',provider);
  await called;
  try{
   await assert.rejects(attempt(createPostgresUsageBudgetStore(other),'competing',provider),{code:'BUDGET_EXHAUSTED'});
   assert.equal(calls,1);
  }finally{release();await first}
  assert.equal((await store.report(monthlyDraftBudgetId(now()))).spentMicros,120n);
  await assert.rejects(attempt(store,'first',provider),{code:'DUPLICATE_RESERVATION'});

  await define('02',50000n);
  const secondMonth=()=>new Date('2041-02-02T00:00:00Z');
  const failed={async generate(){throw Error('uncertain transport')}};
  await assert.rejects(attempt(store,'uncertain',failed,secondMonth),/uncertain transport/);
  assert.equal((await store.report(monthlyDraftBudgetId(secondMonth()))).heldMicros,capacity);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1)',[subject.tenantId]);
  const source=await importResearchSource(db,subject,{title:'Fixture',category:'academic',url:'https://example.com/data',text:'Overnight volatility declined after earnings.',permitted:true});
  let generations=0;
  const generationProvider={async generate(req){
   assert.equal(req.tools,undefined);
   generations++;
   return {content:generations===1?'invalid':JSON.stringify({status:'candidate',hypothesis:'Volatility is lower after earnings.',quote:'volatility declined'}),usage:{inputTokens:50,outputTokens:10}};
  }};
  const input={id:source.id,passageIndex:0};
  const deps={config:{price},clock:secondMonth,provider:generationProvider};
  const result=await generateResearchDraft(db,subject,input,deps);
  assert.equal(result.attemptCount,2);
  assert.equal(result.reportedCostMicros,'120');
  assert.equal(result.citation.quote,'volatility declined');
  assert.deepEqual(await generateResearchDraft(other,subject,input,deps),result);
  assert.equal(generations,2);
  assert.equal((await store.report(monthlyDraftBudgetId(secondMonth()))).spentMicros,120n);
 }finally{
  await Promise.all([db.close(),other.close()]);
 }
});

import { createPostgresWorkflowStore } from '@accelerate/messaging/workflows/postgres';
import { advanceDraftJob, cancelDraftJob, draftDefinition, draftGeneratePath, listDraftJobs, readDraftJob, reviewDraftJob, submitDraftJob } from '../lib/draft-workflows.mjs';

test('draft workflows recover a paid checkpoint, isolate tenants and require an independent immutable review',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const tenantId='drafts-'+crypto.randomUUID();
 const owner={tenantId,id:'author-'+tenantId};
 const peer={tenantId,id:'reviewer-'+tenantId};
 const outsider={tenantId:'foreign-'+tenantId,id:peer.id};
 const config={price:{provider:'fixture',model:'workflow-fixture',version:'1',inputMicrosPerMillion:1000000n,outputMicrosPerMillion:1000000n}};
 const clock=()=>new Date('2043-01-04T00:00:00Z');
 let calls=0;
 const provider={async generate(request){
  calls++;
  assert.equal(request.tools,undefined);
  return {content:JSON.stringify({status:'candidate',hypothesis:'Check whether volatility declined after earnings.',quote:'volatility declined'}),usage:{inputTokens:50,outputTokens:10}};
 }};
 const options={config,provider,clock};
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1)',[tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES ($1),($2)',[owner.id,peer.id]);
  const budget=createPostgresUsageBudgetStore(db);
  await budget.defineBudget({id:monthlyDraftBudgetId(clock()),scope:draftBudgetScope,startsAt:new Date('2043-01-01'),endsAt:new Date('2043-02-01'),limitMicros:40000n});
  const source=await importResearchSource(db,owner,{title:'Earnings notes',url:'https://example.com/draft-workflow',category:'academic',permitted:true,text:'Overnight volatility declined after earnings.'});
  const input={id:source.id,passageIndex:0};
  const submissions=await Promise.all([submitDraftJob(db,owner,input,config),submitDraftJob(other,owner,input,config)]);
  assert.equal(submissions[0].id,submissions[1].id);
  const id=submissions[0].id;
  assert.equal((await listDraftJobs(db,owner)).length,1);
  assert.equal(await readDraftJob(db,outsider,id),null);
  assert.equal(await advanceDraftJob(db,outsider,id,options),null);

  // Simulate a worker dying after persistence but before it commits its activity.
  const persisted=await generateResearchDraft(db,owner,input,options);
  const store=createPostgresWorkflowStore(db);
  await store.update(id,(state,now)=>{
   state.steps[draftGeneratePath]={phase:'active',attempt:1,input:state.input,token:'lost-worker',at:now-2000};
  });
  await advanceDraftJob(other,owner,id,options);
  await db.query("UPDATE accelerate_workflows SET state=jsonb_set(state,$2::text[],'0'::jsonb) WHERE id=$1",[id,['steps',draftGeneratePath,'at']]);
  const waiting=await advanceDraftJob(other,peer,id,options);
  assert.equal(waiting.status,'awaiting-review');
  assert.equal(waiting.draft.id,persisted.id);
  assert.equal(waiting.draft.source.rawSha256,source.rawSha256);
  assert.equal(waiting.canReview,true);
  assert.equal(calls,1);
  assert.ok(waiting.history.some(event=>event.type==='lease-expired'));
  await assert.rejects(reviewDraftJob(db,owner,id,'approved','Conflict of interest'),{status:403});
  await assert.rejects(reviewDraftJob(db,outsider,id,'approved','Cross tenant'),{status:404});
  const outcomes=await Promise.allSettled([
   reviewDraftJob(db,peer,id,'approved','Compared the hypothesis and quote to the source.'),
   reviewDraftJob(other,peer,id,'approved','Duplicate race.')
  ]);
  assert.equal(outcomes.filter(outcome=>outcome.status==='fulfilled').length,1);
  const approved=await readDraftJob(db,owner,id);
  assert.equal(approved.status,'approved');
  assert.equal(approved.draft.citation.quote,'volatility declined');
  assert.equal(approved.history.filter(event=>event.type==='approved').length,1);
  assert.equal((await store.get(id)).status,'completed');
  await assert.rejects(db.query("UPDATE lab_research_draft_reviews SET reason='overwrite' WHERE workflow_id=$1",[id]),
   error=>error.cause?.message.includes('append-only'));
  await assert.rejects(cancelDraftJob(db,owner,id),{status:409});

  const changed={...config,price:{...config.price,version:'2'}};
  const blocked=await submitDraftJob(db,owner,input,changed);
  assert.equal((await advanceDraftJob(db,peer,blocked.id,options)).status,'blocked');
  assert.equal(calls,1);
  const third={...config,price:{...config.price,version:'3'}};
  const cancelled=await submitDraftJob(db,owner,input,third);
  await assert.rejects(cancelDraftJob(db,peer,cancelled.id),{status:403});
  assert.equal((await cancelDraftJob(db,owner,cancelled.id)).status,'cancelled');
  await advanceDraftJob(other,owner,cancelled.id,options);
  assert.equal((await store.get(cancelled.id)).status,'cancelled');
  assert.equal((await readDraftJob(db,owner,cancelled.id)).draft,undefined);
  assert.equal((await store.get(id)).plan.name,draftDefinition.name);
 }finally{
  await Promise.all([db.close(),other.close()]);
 }
});

test('durable extraction blocks invalid evidence and does not resend an ambiguous provider attempt',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const tenantId='draft-fail-'+crypto.randomUUID();
 const subject={tenantId,id:'author-'+tenantId};
 const config={price:{provider:'fixture',model:'workflow-fixture',version:'1',inputMicrosPerMillion:1000000n,outputMicrosPerMillion:1000000n}};
 const clock=()=>new Date('2044-01-04T00:00:00Z');
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1)',[tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES ($1)',[subject.id]);
  await createPostgresUsageBudgetStore(db).defineBudget({id:monthlyDraftBudgetId(clock()),scope:draftBudgetScope,startsAt:new Date('2044-01-01'),endsAt:new Date('2044-02-01'),limitMicros:40000n});
  const input={title:'Evidence',url:'https://example.com/separate-draft',category:'news',text:'Volume rose.',permitted:true};
  const first=await importResearchSource(db,subject,input);
  const second=await importResearchSource(db,subject,{...input,text:'Volume fell.'});
  const queue=async source=>(await submitDraftJob(db,subject,{id:source.id,passageIndex:0},config)).id;
  let calls=0;
  const invalid={async generate(){calls++;return {
   content:'{"status":"candidate","hypothesis":"Test a decline","quote":"None of this is in the passage"}',
   usage:{inputTokens:30,outputTokens:10}
  }}};
  const id=await queue(first);
  const blocked=await advanceDraftJob(db,subject,id,{config,clock,provider:invalid});
  assert.equal(blocked.status,'blocked');
  assert.equal(blocked.blockage,'invalid-draft');
  assert.equal(blocked.draft,undefined);
  assert.equal(blocked.canReview,false);
  assert.equal(calls,2);
  const ambiguous={async generate(){calls++;throw Error('ambiguous transport failure')}};
  const uncertain=await queue(second);
  await advanceDraftJob(db,subject,uncertain,{config,clock,provider:ambiguous});
  await db.query("UPDATE accelerate_workflows SET state=jsonb_set(state,$2::text[],'0'::jsonb) WHERE id=$1",[uncertain,['steps',draftGeneratePath,'at']]);
  const recovered=await advanceDraftJob(db,subject,uncertain,{config,clock,provider:ambiguous});
  assert.equal(recovered.status,'blocked');
  assert.equal(recovered.blockage,'attempt-recorded');
  assert.equal(calls,3);
 }finally{await db.close()}
});

import { DurableWorkflowRunner } from '@accelerate/messaging/workflows';
import { advanceDiscovery, discoveryDefinition, discoveryHandlers, discoveryScheduler, inspectDiscovery, queueManualDiscovery, reviewDiscoveryCandidate, saveDiscoverySchedule } from '../lib/research-discovery.mjs';

test('scheduled discovery recovers a checkpoint, deduplicates DOI leads and retains independent tenant decisions',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const tenantId='discover-'+crypto.randomUUID();
 const reviewer={tenantId,id:'reviewer-'+tenantId};
 const foreign={tenantId:'foreign-'+tenantId,id:reviewer.id};
 const now=new Date();
 const yesterday=new Date(now.getTime()-86400000);
 const weekday=yesterday.getUTCDay();
 const input={topic:'market microstructure',weekday,enabled:true};
 let calls=0;
 const load=async(_db,request)=>{
  calls++;
  assert.equal(request.topic,input.topic);
  assert.equal((Date.parse(request.end)-Date.parse(request.start))/86400000,6);
  return [
   {DOI:'10.1234/VOLATILITY',title:['Market volatility']},
   {DOI:'10.1234/volatility',title:['Duplicate case']},
   {DOI:'https://ignored.example/path',title:['Invalid DOI']}
  ];
 };
 const options={load,scheduled:true,clock:()=>now};
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[tenantId,foreign.tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES ($1)',[reviewer.id]);
  await saveDiscoverySchedule(db,reviewer,input,new Date(yesterday.toISOString().slice(0,10)+'T00:00:00Z'));
  const claims=await Promise.all([discoveryScheduler(db).tick(),discoveryScheduler(other).tick()]);
  assert.equal(claims.filter(Boolean).length,1);
  const before=await inspectDiscovery(db,reviewer);
  assert.equal(before.runs.length,1);
  assert.equal(before.runs[0].origin,'scheduled');
  const id=before.runs[0].id;
  const first=new DurableWorkflowRunner(createPostgresWorkflowStore(db),[discoveryDefinition],discoveryHandlers(db,options));
  assert.equal(await first.tick(id),true);
  assert.equal(calls,1);
  assert.equal((await inspectDiscovery(db,reviewer)).pending,0);

  // A new worker resumes the saved scan before publication.
  await advanceDiscovery(other,reviewer,id,options);
  assert.equal(calls,1);
  const after=await inspectDiscovery(db,reviewer);
  assert.equal(after.pending,1);
  assert.deepEqual(after.runs[0].result,{status:'scanned',matched:1,queued:1});
  const candidate=after.candidates[0];
  assert.equal(candidate.url,'https://doi.org/10.1234/volatility');
  assert.equal(candidate.workflow_id,id);
  assert.equal(await db.query('SELECT 1 FROM lab_discovery_notices WHERE workflow_id=$1',[id]).then(r=>r.rowCount),1);
  assert.equal((await inspectDiscovery(db,foreign)).candidates.length,0);
  await assert.rejects(advanceDiscovery(db,foreign,id,options),{status:404});
  await assert.rejects(reviewDiscoveryCandidate(db,foreign,{doi:candidate.doi,decision:'accepted',reason:'Wrong tenant.'}),{status:409});
  const decisions=await Promise.allSettled([
   reviewDiscoveryCandidate(db,reviewer,{doi:candidate.doi,decision:'accepted',reason:'Relevant lead.'}),
   reviewDiscoveryCandidate(other,reviewer,{doi:candidate.doi,decision:'dismissed',reason:'Concurrent review.'})
  ]);
  assert.equal(decisions.filter(result=>result.status==='fulfilled').length,1);

  await saveDiscoverySchedule(db,reviewer,{...input,enabled:false},now);
  assert.equal((await inspectDiscovery(db,reviewer)).settings.enabled,false);
  assert.equal(await discoveryScheduler(db).tick(),false);
  const manual=await queueManualDiscovery(db,reviewer,now);
  assert.equal(await queueManualDiscovery(other,reviewer,now),manual);
  await advanceDiscovery(db,reviewer,manual,options);
  const final=await inspectDiscovery(db,reviewer);
  assert.equal(final.candidates.length,1);
  assert.equal(final.pending,0);
  assert.equal(final.runs.find(run=>run.origin==='manual').result.queued,0);
  assert.equal(calls,2);
 }finally{await Promise.all([db.close(),other.close()])}
});

import { closedReportWindow, deliverNextReport, queueDailyReport, readDailyReports, reportMetrics, saveReportPreferences, tickDailyReports } from '../lib/daily-reports.mjs';

test('daily inbox uses persisted UTC metrics, deduplicates delivery and exposes terminal delivery failures',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const tenantId='reports-'+crypto.randomUUID();
 const owner={tenantId,id:'report-owner-'+tenantId};
 const peer={tenantId,id:'report-peer-'+tenantId};
 const outsider={tenantId:'other-'+tenantId,id:owner.id};
 const now=new Date('2046-08-02T03:00:00Z');
 const prefs={research:true,portfolio:true,risk:true,failedJobs:true};
 const book='book-'+tenantId, outsideBook='outside-'+book;
 const job='job-'+tenantId;
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[tenantId,outsider.tenantId]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES ($1),($2)',[owner.id,peer.id]);
  await db.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES ($1,$2),($1,$3),($4,$2)',[tenantId,owner.id,peer.id,outsider.tenantId]);
  await db.query(`INSERT INTO lab_paper_books(id,tenant_id,name,created_at) VALUES
   ($1,$2,'fixture-private-book','2046-07-01'),($3,$4,'other-private-book','2046-07-01')`,[book,tenantId,outsideBook,outsider.tenantId]);
  await db.query(`INSERT INTO lab_paper_valuations(book_id,observed_at,session_date,cash_minor,equity_minor,positions) VALUES
   ($1,'2046-07-31T18:00:00Z','2046-07-31',100,12345,'[]'),($1,'2046-08-01T18:00:00Z','2046-08-01',200,12645,'[]'),
   ($1,'2046-08-02T00:00:00Z','2046-08-02',900,99999,'[]'),($2,'2046-08-01T18:00:00Z','2046-08-01',100,99999,'[]')`,[book,outsideBook]);
  await db.query("INSERT INTO lab_paper_halt_events(id,book_id,actor_id,halted,reason,occurred_at) VALUES ($1,$2,$3,true,'fixture-secret-reason','2046-08-01T23:59:59Z')",[job,book,owner.id]);
  await db.query("INSERT INTO accelerate_workflows(id,state) VALUES($1,'{}')",[job]);
  await db.query('INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3)',[job,tenantId,owner.id]);
  await db.query("INSERT INTO accelerate_workflow_history(instance_id,event) VALUES($1,$2::jsonb),($1,$3::jsonb)",[job,
   JSON.stringify({at:Date.parse('2046-08-01T00:00:00Z'),type:'failed'}),JSON.stringify({at:Date.parse('2046-08-02T00:00:00Z'),type:'completed'})]);
  const expected={
   research:{completedJobs:0,discoveredLeads:0,approvedDrafts:0},
   portfolio:{books:1,valued:1,markedDuringDay:1,comparable:1,equityMinor:'12645',cashMinor:'200',equityChangeMinor:'300'},
   risk:{halts:1,rejectedOrders:0,riskDenials:0},failedJobs:{total:1}
  };
  assert.deepEqual(await reportMetrics(db,tenantId,closedReportWindow(now)),expected);
  assert.equal(await queueDailyReport(db,owner,now),false);
  await saveReportPreferences(db,owner,prefs);
  await saveReportPreferences(db,peer,{research:false,portfolio:false,risk:false,failedJobs:true});
  const concurrent=await Promise.all([queueDailyReport(db,owner,now),queueDailyReport(other,owner,now)]);
  assert.equal(concurrent.filter(Boolean).length,1);
  const report=(await readDailyReports(db,owner)).reports[0];
  assert.equal(report.status,'pending');
  assert.equal(report.body,null);
  assert.deepEqual((await readDailyReports(db,outsider)).reports,[]);
  const worker=await tickDailyReports(other,now);
  assert.deepEqual(worker,{queued:1,published:2,failures:0});
  const delivered=(await readDailyReports(db,owner)).reports;
  assert.equal(delivered.length,1);
  assert.equal(delivered[0].status,'delivered');
  assert.deepEqual(delivered[0].body,expected);
  assert.deepEqual((await readDailyReports(db,peer)).reports[0].body,{failedJobs:{total:1}});
  assert.ok(!JSON.stringify(delivered).includes('fixture-secret'));
  assert.deepEqual(await tickDailyReports(db,now),{queued:0,published:0,failures:0});

  const tomorrow=new Date('2046-08-03T03:00:00Z');
  await queueDailyReport(db,owner,tomorrow);
  await saveReportPreferences(db,owner,{...prefs,research:false});
  await deliverNextReport(db);
  assert.equal((await readDailyReports(db,owner)).reports[0].status,'suppressed');
  assert.equal((await readDailyReports(db,owner)).reports[0].body,null);

  await queueDailyReport(db,peer,tomorrow);
  await db.query(`
   UPDATE accelerate_outbox SET envelope=jsonb_set(envelope,'{type}','"corrupt-event"')
   WHERE id=(SELECT id FROM lab_daily_reports WHERE tenant_id=$1 AND identity_id=$2 AND report_day='2046-08-02')
  `,[tenantId,peer.id]);
  assert.equal((await deliverNextReport(db,{retryDelayMs:0})).status,'retry');
  assert.equal((await deliverNextReport(other,{retryDelayMs:0})).status,'retry');
  assert.equal((await deliverNextReport(db,{retryDelayMs:0})).status,'dead-letter');
  const failed=(await readDailyReports(db,peer)).reports[0];
  assert.equal(failed.status,'delivery-failed');
  assert.equal(failed.attempt,3);
  assert.equal(failed.body,null);
 }finally{await Promise.all([db.close(),other.close()])}
});

import { releaseReadiness } from '../lib/release-readiness.mjs';
import { inspectRecovery } from '../scripts/recovery-check.mjs';

test('release posture rejects migration ownership and operator bindings while recovery inspection is read-only',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const owner=createPostgresDatabase(new pg.Pool({connectionString}));
 const role='lab_smoke_'+crypto.randomUUID().replaceAll('-','');
 let runtime;
 const env={VERCEL_ENV:'production',LAB_APP_URL:'https://ai-trading-lab-accelerate-dabb0854.vercel.app',CRON_SECRET:'fixture'};
 try{
  await migrateLab(owner);
  await owner.query(`CREATE ROLE ${role}`);
  await owner.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await owner.query(`GRANT SELECT ON public.accelerate_migrations TO ${role}`);
  await owner.query(`GRANT INSERT ON public.accelerate_audit_events TO ${role}`);
  runtime=createPostgresDatabase(new pg.Pool({connectionString,options:'-c role='+role}));
  const ok=await releaseReadiness(runtime,env);
  assert.equal(ok.ready,true);
  assert.deepEqual(ok.migrations,{applied:manifest.length,pending:0});
  assert.equal((await releaseReadiness(owner,env)).checks.runtimeLeastPrivilege,false);
  const unsafe=await releaseReadiness(runtime,{...env,DATABASE_POSTGRES_PASSWORD:'fixture-never-return'});
  assert.equal(unsafe.ready,false);
  assert.equal(unsafe.checks.unusedDatabaseBindingsAbsent,false);
  assert.doesNotMatch(JSON.stringify(unsafe),/fixture-never-return/);
  const recovered=await inspectRecovery(owner);
  assert.equal(recovered.passed,true);
  assert.equal(recovered.readOnly,true);
  assert.equal(recovered.appliedMigrations,manifest.length);
  assert.match(recovered.counts.paper_journals,/^\d+$/);
 }finally{
  if(runtime)await runtime.close();
  await owner.close();
 }
});

import { createPaperBroker, paperClientOrderId, paperOrderPayload, PAPER_HOST } from '../lib/alpaca-paper.mjs';

test('paper submissions use one POST across pools and reconcile an ambiguous outcome without resending',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const accountId=crypto.randomUUID(), remoteId=crypto.randomUUID();
 const account={id:accountId,status:'ACTIVE',trading_blocked:false,account_blocked:false};
 const env={VERCEL_ENV:'production',LAB_EXTERNAL_PAPER_ENABLED:'1',ALPACA_TRADING_BASE_URL:PAPER_HOST,
  ALPACA_API_KEY_ID:'fixture',ALPACA_API_SECRET_KEY:'fixture',ALPACA_PAPER_ACCOUNT_ID:accountId};
 const terms={symbol:'AAPL',side:'buy',shares:2,limitPrice:'100.00'};
 const clientId=paperClientOrderId(accountId,'first'), rejectedId=paperClientOrderId(accountId,'rejected');
 const goneId=paperClientOrderId(accountId,'never-confirmed'), successId=paperClientOrderId(accountId,'confirmed');
 const orders=new Map();
 let submits=0;
 const transport={async send(req){
  if (req.url==='/v2/account') return {status:200,body:account};
  if (req.method==='GET') {
   const key=new URL(req.url,PAPER_HOST).searchParams.get('client_order_id');
   return orders.has(key)?{status:200,body:orders.get(key)}:{status:404};
  }
  assert.equal(req.method,'POST');
  assert.equal(req.url,'/v2/orders');
  submits++;
  const key=req.body.client_order_id;
  if (key===rejectedId) return {status:403,body:{message:'fixture-insufficient-buying-power'}};
  if (key===clientId || key===successId) orders.set(key,{...req.body,id:remoteId,status:'accepted',filled_qty:'0'});
  if (key===successId) return {status:201,body:orders.get(key)};
  throw Error('lost broker response');
 }};
 try{
  await migrateLab(db);
  const a=createPaperBroker({db,transport,env}), b=createPaperBroker({db:other,transport,env});
  await Promise.all([a.submit(terms,clientId),b.submit(terms,clientId)]);
  const observed=await b.submit(terms,clientId);
  assert.equal(observed.status,'observed');
  assert.equal(observed.order.id,remoteId);
  assert.equal(submits,1);
  await assert.rejects(a.submit({...terms,shares:3},clientId),/Conflicting paper order identity/);
  orders.set(clientId,{...paperOrderPayload({...terms,shares:5},clientId),id:remoteId,status:'accepted',filled_qty:'0'});
  await assert.rejects(b.submit(terms,clientId),/different terms/);
  const denied=await a.submit(terms,rejectedId);
  assert.equal(denied.status,'rejected');
  assert.deepEqual(await b.submit(terms,rejectedId),denied);
  assert.equal(submits,2);
  assert.equal((await a.submit(terms,goneId)).status,'unknown');
  await db.query("UPDATE accelerate_idempotency SET expires=clock_timestamp()-interval '1 second' WHERE key LIKE 'alpaca-paper:%'");
  assert.equal((await b.submit(terms,goneId)).status,'unknown');
  assert.equal(submits,3);
  // Even when temporary idempotency state is lost, a durable intent can only reconcile.
  await db.query("DELETE FROM accelerate_idempotency WHERE key LIKE 'alpaca-paper:%'");
  assert.equal((await b.submit(terms,goneId)).status,'unknown');
  assert.equal(submits,3);
  const accepted=await a.submit(terms,successId);
  assert.equal(accepted.order.status,'accepted');
  assert.deepEqual(await b.submit(terms,successId),accepted);
  assert.equal(submits,4);
 }finally{await Promise.all([db.close(),other.close()])}
});

import { mapPaperBrokerAccount,readBrokerReconciliation,reconcilePaperBroker } from '../lib/paper-broker-reconciliation.mjs';

test('mapped paper broker reconciliation serializes requests, records drift and keeps the book halted',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const tenantId='broker-'+crypto.randomUUID(),foreign='other-'+tenantId,actorId='risk-'+tenantId;
 const accountId=crypto.randomUUID();
 const observer={async snapshot(expected){
  calls++;
  assert.equal(expected,accountId);
  if(snapshot instanceof Error)throw snapshot;
  return snapshot;
 }};
 let calls=0;
 let snapshot={account:{id:accountId,cash:'1000.00',currency:'USD'},positions:[],openOrderCount:0};
 try{
  await migrateLab(db);
  await db.query('INSERT INTO lab_tenants(id,name) VALUES ($1,$1),($2,$2)',[tenantId,foreign]);
  await db.query('INSERT INTO accelerate_identities(id) VALUES ($1)',[actorId]);
  const book=await createPaperBook(db,{tenantId,name:'Dedicated paper',capital:'1000.00'});
  const second=await createPaperBook(db,{tenantId:foreign,name:'Foreign',capital:'1000.00'});
  const scope={tenantId,bookId:book.id};
  assert.equal((await readBrokerReconciliation(db,scope)).mapped,false);
  await assert.rejects(reconcilePaperBroker(db,{...scope,actorId,requestId:crypto.randomUUID()},{observer}),{status:409});
  assert.equal(calls,0);
  await mapPaperBrokerAccount(db,{...scope,accountId});
  await mapPaperBrokerAccount(db,{...scope,accountId});
  await assert.rejects(mapPaperBrokerAccount(db,{tenantId:foreign,bookId:second.id,accountId}),{status:409});
  await assert.rejects(readBrokerReconciliation(db,{...scope,tenantId:foreign}),{status:404});
  await assert.rejects(setPaperHalt(db,{...scope,actorId,halted:false,reason:'Try to resume'}),/cannot resume/);

  const first={...scope,actorId,requestId:crypto.randomUUID()};
  const checks=await Promise.all([reconcilePaperBroker(db,first,{observer}),reconcilePaperBroker(other,first,{observer})]);
  assert.deepEqual(checks[0],checks[1]);
  assert.equal(checks[0].status,'matched');
  assert.equal(checks[0].halted,true);
  assert.equal(calls,1);

  // Represent a legacy/imported active book to exercise the emergency halt path.
  await db.query('UPDATE lab_paper_books SET halted=false WHERE id=$1',[book.id]);
  snapshot={...snapshot,account:{...snapshot.account,cash:'999.99'}};
  const drift=await reconcilePaperBroker(other,{...first,requestId:crypto.randomUUID()},{observer});
  assert.equal(drift.status,'drift');
  assert.deepEqual(drift.reasons,['CASH_MISMATCH']);
  assert.equal(drift.halted,true);
  assert.deepEqual((await readBrokerReconciliation(db,scope)).latest,drift);
  assert.equal((await db.query('SELECT halted FROM lab_paper_books WHERE id=$1',[book.id])).rows[0].halted,true);
  snapshot=Error('private remote error must not persist');
  const failure=await reconcilePaperBroker(db,{...first,requestId:crypto.randomUUID()},{observer});
  assert.equal(failure.status,'unavailable');
  assert.deepEqual(failure.reasons,['BROKER_SNAPSHOT_UNAVAILABLE']);
  const audit=await db.query('SELECT reason FROM lab_paper_halt_events WHERE book_id=$1',[book.id]);
  assert.equal(audit.rows.length,1);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM lab_paper_fills WHERE book_id=$1',[book.id])).rows[0].count,0);
  await assert.rejects(db.query("UPDATE lab_paper_broker_checks SET checks='{}' WHERE book_id=$1",[book.id]),
   error=>error.cause?.message.includes('append-only'));
 }finally{await Promise.all([db.close(),other.close()])}
});

import { linkPaperBrokerOrder,syncPaperBrokerFills,cancelLinkedPaperOrder } from '../lib/paper-external-orders.mjs';
import { paperIntentIdentity } from '../lib/alpaca-paper.mjs';

test('linked paper orders post partial executions once and recover a cancelled order without resending',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const worker=createPostgresDatabase(new pg.Pool({connectionString}));
 const accountId=crypto.randomUUID();
 const brokerId=crypto.randomUUID();
 const orderId='approved-print';
 const terms={symbol:'AAPL',side:'buy',shares:5,limitPrice:'100.00'};
 const clock=()=>new Date('2047-02-04T14:15:00Z');
 const submittedAt='2047-02-04T14:00:00.000Z';
 try{
  const {tenantId}=await seedRoleFixtures(db);
  const trader=await fixtureActor(db,'paper-trader','paper.execute');
  const approver=await fixtureActor(db,'risk-admin','risk.manage');
  await denyFixtureActor(db,'viewer','risk.manage');
  const book=await createPaperBook(db,{tenantId,name:'Paper settlement',capital:'1000.00',now:new Date('2047-02-04T13:00:00Z')});
  const scope={bookId:book.id,tenantId,orderId};
  await mapPaperBrokerAccount(db,{tenantId,bookId:book.id,accountId});
  await db.query("INSERT INTO lab_paper_orders(book_id,id,fingerprint,payload,proposed_by,state) VALUES($1,$2,'fixture',$3::jsonb,$4,'proposed')",
   [book.id,orderId,JSON.stringify(terms),trader.id]);
  const clientId=paperClientOrderId(book.id,orderId);
  const remoteBase={id:brokerId,clientOrderId:clientId,symbol:'AAPL',side:'buy',quantity:'5',limitPrice:'100.00',submittedAt};
  let remote={...remoteBase,status:'partially_filled',filledQuantity:'2.000'};
  const first={activityType:'FILL',id:'exec-1',orderId:brokerId,symbol:'AAPL',side:'buy',price:'98.10',
    quantity:'2',cumulativeQuantity:'2',transactionTime:'2047-02-04T14:05:00.123456Z'};
  const next={...first,id:'exec-2',price:'99.00',quantity:'1',cumulativeQuantity:'3',transactionTime:'2047-02-04T14:06:00.000Z'};
  let activities=[first];
  const observer={async lookup(client,expected){assert.equal(client,clientId);assert.equal(expected,accountId);return remote},
    async fills(id,after,expected){assert.equal(id,brokerId);assert.equal(after,submittedAt);assert.equal(expected,accountId);return activities}};
  await assert.rejects(linkPaperBrokerOrder(db,scope,{observer}),{code:'INDEPENDENT_APPROVAL_REQUIRED'});
  await decideOrder(db,{bookId:book.id,tenantId,actorId:approver.id,id:orderId,decision:'approved',reason:'Independent fixture'});
  await assert.rejects(linkPaperBrokerOrder(db,scope,{observer}),{code:'BROKER_SUBMISSION_INTENT_REQUIRED'});
  const intent=paperIntentIdentity(accountId,clientId,terms);
  await db.query('INSERT INTO lab_paper_broker_intents(key,fingerprint) VALUES($1,$2)',[intent.key,intent.fingerprint]);
  assert.deepEqual(await linkPaperBrokerOrder(db,scope,{observer}),{linked:true});
  await assert.rejects(decideOrder(db,{bookId:book.id,tenantId,actorId:approver.id,id:orderId,decision:'cancelled',reason:'Attempt local cancel'}),/requires broker cancellation/);
  activities=[{...first,quantity:'1.5'}];
  await assert.rejects(syncPaperBrokerFills(db,scope,{observer,clock}),{code:'UNSUPPORTED_BROKER_FILL_QUANTITY'});
  assert.equal((await db.query('SELECT 1 FROM lab_paper_fills WHERE book_id=$1',[book.id])).rowCount,0);
  activities=[first];
  const posted=await Promise.all([syncPaperBrokerFills(db,scope,{observer,clock}),syncPaperBrokerFills(worker,scope,{observer,clock})]);
  assert.deepEqual(posted.map(result=>result.posted).sort(),[0,1]);
  remote={...remote,status:'partially_filled',filledQuantity:'3'};
  activities=[next];
  await assert.rejects(syncPaperBrokerFills(db,scope,{observer,clock}),{code:'BROKER_FILL_COVERAGE_MISMATCH'});
  activities=[first,next];
  assert.equal((await syncPaperBrokerFills(worker,scope,{observer,clock})).posted,1);
  const ledger=await reconcilePaperBook(db,{bookId:book.id,tenantId});
  assert.equal(ledger.cash,'704.80');
  assert.equal(ledger.positions[0].shares,'3');
  assert.equal(ledger.matched,true);
  assert.equal(ledger.halted,true);
  const receipt=(await db.query('SELECT fill_id FROM lab_paper_broker_fills WHERE book_id=$1 LIMIT 1',[book.id])).rows[0];
  await assert.rejects(reversePaperFill(db,{bookId:book.id,tenantId,actorId:approver.id,fillId:receipt.fill_id,reason:'Cannot revert broker truth'}),/broker-side/);
  const journals=await db.query("SELECT 1 FROM accelerate_ledger_journals WHERE book=$1 AND id LIKE 'fill:broker:%'",[book.id]);
  assert.equal(journals.rowCount,2);

  let cancelCalls=0;
  const broker={...observer,async cancel(id,expected){
   assert.equal(id,clientId);assert.equal(expected.brokerOrderId,brokerId);
   cancelCalls++;
   throw Error('after sending cancellation');
  }};
  const cancellation=await Promise.all([cancelLinkedPaperOrder(db,scope,{broker}),cancelLinkedPaperOrder(worker,scope,{broker})]);
  assert.ok(cancellation.every(result=>result.status==='unknown'));
  assert.equal(cancelCalls,1);
  remote={...remote,status:'canceled'};
  assert.deepEqual(await cancelLinkedPaperOrder(worker,scope,{broker}),{status:'terminal',brokerStatus:'canceled'});
  assert.deepEqual(await cancelLinkedPaperOrder(db,scope,{broker}),{status:'terminal',brokerStatus:'canceled'});
  assert.equal(cancelCalls,1);
  assert.equal((await syncPaperBrokerFills(db,scope,{observer,clock})).posted,0);
 }finally{await Promise.all([db.close(),worker.close()])}
});

import { armPaperDispatch,advancePaperDispatch,paperDispatchEnabled,queuePaperDispatch } from '../lib/paper-dispatch.mjs';

test('hosted paper workflow rechecks risk before dispatch and reconciles a lost submission across workers',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 let scope;
 const accountId=crypto.randomUUID(),brokerId=crypto.randomUUID();
 const env={VERCEL_ENV:'production',LAB_EXTERNAL_PAPER_ENABLED:'1',ALPACA_TRADING_BASE_URL:PAPER_HOST,
  ALPACA_API_KEY_ID:'fixture',ALPACA_API_SECRET_KEY:'fixture',ALPACA_PAPER_ACCOUNT_ID:accountId};
 const now=new Date('2048-02-04T16:04:00.000Z'),clock=()=>now;
 const order={symbol:'AAPL',side:'buy',shares:1,limitPrice:'100.00',fee:'0.00'};
 let submitCalls=0,cash='10000.00',positions=[],openOrderCount=0,ask='100.00',normalized,raw;
 let activities=[];
 const observer={
  async snapshot(expected){assert.equal(expected,accountId);return {account:{id:accountId,cash,currency:'USD'},positions,openOrderCount}},
  async lookup(id,expected){assert.equal(expected,accountId);return normalized?.clientOrderId===id?normalized:null},
  async fills(id,_after,expected){assert.equal(id,brokerId);assert.equal(expected,accountId);return activities}
 };
 const quotes=async()=>({AAPL:{price:'99.50',bid:'99.00',ask,at:now.toISOString()}});
 const transport={async send(req){
  if(req.url==='/v2/account')return {status:200,body:{id:accountId,status:'ACTIVE',trading_blocked:false,account_blocked:false}};
  if(req.method==='GET'){
   const requested=new URL(req.url,PAPER_HOST).searchParams.get('client_order_id');
   return raw?.client_order_id===requested?{status:200,body:raw}:{status:404};
  }
  assert.equal(req.method,'POST');
  submitCalls++;
  if(req.body.client_order_id===paperClientOrderId(scope.bookId,'order-rejected')){
   return {status:403,body:{message:'fixture broker rejection'}};
  }
  assert.equal(req.body.client_order_id,paperClientOrderId(scope.bookId,scope.orderId));
  raw={...req.body,id:brokerId,status:'accepted',filled_qty:'0',submitted_at:now.toISOString()};
  normalized={id:brokerId,clientOrderId:raw.client_order_id,symbol:'AAPL',side:'buy',quantity:'1',limitPrice:'100.00',
    status:'accepted',filledQuantity:'0',submittedAt:now.toISOString()};
  throw Error('paper broker accepted but response was lost');
 }};
 const options={broker:createPaperBroker({env,transport,db}),observer,quotes,clock};
 const otherOptions={...options,broker:createPaperBroker({env,transport,db:other})};
 try{
  const {tenantId}=await seedRoleFixtures(db);
  const trader=await fixtureActor(db,'paper-trader','paper.execute');
  const approver=await fixtureActor(db,'risk-admin','risk.manage');
  await denyFixtureActor(db,'paper-trader','risk.manage');
  await denyFixtureActor(db,'risk-admin','paper.execute');
  assert.equal(paperDispatchEnabled(env),false);
  assert.equal(paperDispatchEnabled({...env,LAB_PAPER_RECONCILIATION_ENABLED:'1'}),true);
  const book=await createPaperBook(db,{tenantId,name:'Paper dispatch fixture',capital:'10000.00',now:new Date('2048-02-04T13:00:00Z')});
  scope={tenantId,actorId:trader.id,bookId:book.id,orderId:'order-a'};
  const operator={...scope,actorId:approver.id};
  await mapPaperBrokerAccount(db,{tenantId,bookId:book.id,accountId});
  await db.query(`INSERT INTO lab_market_sessions(session_date,open_at,close_at,source)
   VALUES ('2048-02-04','2048-02-04T14:30:00Z','2048-02-04T21:00:00Z','fixture') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO lab_paper_risk_marks(book_id,peak_equity,day_opening_equity,session_date,marked_at)
   VALUES($1,'10000.00','10000.00','2048-02-04','2048-02-04T15:00:00Z')`,[book.id]);
  async function approveProposal(id) {
   const proposed=await proposeOrder(db,{...scope,order:{...order,id},quotes:await quotes(),now});
   assert.equal(proposed.state,'proposed');
   await assert.rejects(decideOrder(db,{...scope,id,decision:'approved',reason:'Self approval'}),/Independent approval required/);
   await decideOrder(db,{...operator,id,decision:'approved',reason:'Independent review'});
  }
  cash='9999.99';
  assert.deepEqual(await armPaperDispatch(db,operator,{observer}),{armed:false,reason:'CASH_MISMATCH'});
  cash='10000.00';
  assert.deepEqual(await armPaperDispatch(db,operator,{observer}),{armed:true});
  await approveProposal(scope.orderId);
  await setPaperHalt(db,{...operator,halted:true,reason:'Test the halt gate'});
  await assert.rejects(queuePaperDispatch(db,scope),{code:'HALTED'});
  assert.deepEqual(await armPaperDispatch(db,operator,{observer}),{armed:true});
  await assert.rejects(simulateApprovedOrder(db,{...scope,id:scope.orderId,quotes:{},now}),/cannot simulate/);
  const submissions=await Promise.all([queuePaperDispatch(db,scope),queuePaperDispatch(other,scope)]);
  assert.equal(submissions[0].id,submissions[1].id);
  await assert.rejects(decideOrder(db,{tenantId,bookId:book.id,id:scope.orderId,actorId:approver.id,decision:'cancelled',reason:'Use broker instead'}),/requires broker cancellation/);

  const first=await advancePaperDispatch(db,scope,options);
  assert.equal(first.submission.status,'unknown');
  assert.equal(submitCalls,1);
  // Model a worker that loses the SDK checkpoint after the adapter commits the intent.
  await db.query(`UPDATE accelerate_workflows SET state=jsonb_set(state,$2::text[],$3::jsonb)
   WHERE id=$1`,[submissions[0].id,['steps','/submit'],JSON.stringify({phase:'ready',input:{},attempt:1,at:0})]);
  const recovery=await advancePaperDispatch(other,scope,otherOptions);
  assert.equal(recovery.submission.status,'recovering');
  assert.equal(submitCalls,1);

  normalized={...normalized,status:'filled',filledQuantity:'1'};
  activities=[{activityType:'FILL',id:'fill-a',orderId:brokerId,symbol:'AAPL',side:'buy',
   price:'99.50',quantity:'1',cumulativeQuantity:'1',transactionTime:now.toISOString()}];
  cash='9900.50';
  positions=[{symbol:'AAPL',side:'long',assetClass:'us_equity',qty:'1'}];
  const completed=await advancePaperDispatch(other,scope,otherOptions);
  assert.equal(completed.status,'completed');
  assert.equal(completed.result.status,'filled');
  assert.equal(completed.settled,true);
  assert.equal(submitCalls,1);
  const ledger=await reconcilePaperBook(db,{tenantId,bookId:book.id});
  assert.equal(ledger.cash,'9900.50');
  assert.equal(ledger.halted,true);

  const bad={...scope,orderId:'order-b'};
  assert.deepEqual(await armPaperDispatch(db,operator,{observer}),{armed:true});
  await approveProposal(bad.orderId);
  await queuePaperDispatch(db,bad);
  ask='100.01';
  const blocked=await advancePaperDispatch(db,bad,options);
  assert.equal(blocked.submission.reason,'LIMIT_OUTSIDE_EXECUTABLE_QUOTE');
  assert.equal(blocked.settled,true);
  assert.equal(submitCalls,1);

  ask='100.00';
  const rejectedScope={...scope,orderId:'order-rejected'};
  assert.deepEqual(await armPaperDispatch(db,operator,{observer}),{armed:true});
  await approveProposal(rejectedScope.orderId);
  await queuePaperDispatch(db,rejectedScope);
  const rejected=await advancePaperDispatch(other,rejectedScope,otherOptions);
  assert.equal(rejected.submission.status,'rejected');
  assert.equal(rejected.settled,true);
  assert.equal((await advancePaperDispatch(db,rejectedScope,options)).submission.status,'rejected');
  assert.equal(submitCalls,2);
  const afterRejection=await reconcilePaperBook(db,{tenantId,bookId:book.id});
  assert.equal(afterRejection.cash,ledger.cash);
  assert.equal(afterRejection.halted,true);
 }finally{await Promise.all([db.close(),other.close()])}
});

import {
 advanceScheduledEvaluation,dispatchScheduledEvaluations,inspectScheduledEvaluations,
 queueScheduledEvaluation,saveScheduledEvaluation,scheduledEvaluationDefinition,scheduledEvaluationHandlers
} from '../lib/scheduled-evaluations.mjs';

test('scheduled evaluation shares one session job, replays its pinned bars and blocks retired rules',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const connectionString=process.env.TEST_DATABASE_URL;
 const db=createPostgresDatabase(new pg.Pool({connectionString}));
 const other=createPostgresDatabase(new pg.Pool({connectionString}));
 const session='2049-07-30';
 const now=new Date('2049-08-01T03:00:00Z');
 const settings={symbol:'SWAAA',benchmark:'SWBBB',strategy:'momentum',version:'1.0.0',enabled:true};
 let reads=0;
 const options={load:async query=>{
  reads++;
  const bars=[];
  for(let t=Date.parse(query.end); bars.length<480; t-=86400000) {
   const date=new Date(t);
   if(date.getUTCDay()>=1&&date.getUTCDay()<=5)bars.unshift({date:date.toISOString().slice(0,10),open:100+bars.length/2,close:101+bars.length/2});
  }
  assert.equal(bars.at(-1).date,session);
  const benchmark=bars.map(bar=>({...bar}));
  bars.at(-1).close=200;
  const payload={source:'Alpaca',feed:'iex',adjustment:'split',symbol:query.symbol,benchmarkSymbol:query.benchmarkSymbol,
   requestedStart:query.start,requestedEnd:query.end,bars,benchmark};
  const datasetId=await experimentDigest(payload);
  await db.query("INSERT INTO lab_datasets(id,query_key,retrieved_at,payload) VALUES($1,'fixture',now(),$2::jsonb) ON CONFLICT DO NOTHING",[datasetId,JSON.stringify(payload)]);
  return {...payload,datasetId};
 }};
 try{
  const {tenantId}=await seedRoleFixtures(db);
  const reviewer=await fixtureActor(db,'strategy-reviewer','research.review');
  const approver=await fixtureActor(db,'risk-admin','risk.manage');
  const trader=await fixtureActor(db,'paper-trader','paper.execute');
  const outsider={tenantId:'unrelated-'+tenantId,id:reviewer.id};
  await denyFixtureActor(db,'paper-trader','research.review');
  await denyFixtureActor(db,'viewer','risk.manage');
  await assert.rejects(saveScheduledEvaluation(db,reviewer,settings),{code:'APPROVED_STRATEGY_REQUIRED'});
  for(const id of ['momentum','trend']){
   await reviewStrategy(db,{tenantId,actorId:reviewer.id,id,version:'1.0.0',to:'validated',evidence:'Deterministic fixture'});
   await reviewStrategy(db,{tenantId,actorId:reviewer.id,id,version:'1.0.0',to:'approved',evidence:'Approved fixture'});
  }
  await saveScheduledEvaluation(db,reviewer,settings);
  await assert.rejects(queueScheduledEvaluation(db,reviewer,{now}),{code:'MARKET_SESSION_NOT_SYNCHRONIZED'});
  await db.query(`INSERT INTO lab_market_sessions(session_date,open_at,close_at,source) VALUES
   ($1,'2049-07-30T13:30Z','2049-07-30T20:00Z','fixture')`,[session]);
  await db.query(`INSERT INTO lab_market_calendar_ranges(start_date,end_date)
   VALUES('2049-07-30','2049-07-30'),('2049-07-31','2049-07-31')`);
  await db.query("INSERT INTO lab_market_watch(symbol,last_session) VALUES($1,$3),($2,$3)",[settings.symbol,settings.benchmark,session]);
  await db.query("INSERT INTO lab_daily_bars(symbol,feed,adjustment,session_date,payload) VALUES($1,'iex','split',$2,'{}')",[settings.symbol,session]);
  await assert.rejects(queueScheduledEvaluation(db,reviewer,{now}),{code:'MARKET_SESSION_NOT_SYNCHRONIZED'});
  await db.query("INSERT INTO lab_daily_bars(symbol,feed,adjustment,session_date,payload) VALUES($1,'iex','split',$2,'{}')",[settings.benchmark,session]);
  assert.equal((await dispatchScheduledEvaluations(db,now)).queued,1);
  const jobs=await Promise.all([queueScheduledEvaluation(db,reviewer,{now}),queueScheduledEvaluation(other,reviewer,{origin:'scheduled',now})]);
  assert.equal(jobs[0].id,jobs[1].id);
  assert.equal(jobs.filter(job=>job.queued).length,0);
  assert.equal((await dispatchScheduledEvaluations(db,now)).queued,0);
  const id=jobs[0].id;
  await assert.rejects(advanceScheduledEvaluation(other,outsider,id,options),{code:'EVALUATION_NOT_FOUND'});

  const first=new DurableWorkflowRunner(createPostgresWorkflowStore(db),[scheduledEvaluationDefinition],scheduledEvaluationHandlers(db,options));
  assert.equal(await first.tick(id),true);
  await advanceScheduledEvaluation(other,reviewer,id,{load:()=>assert.fail('Must reuse pinned dataset after restart')});
  const completed=(await inspectScheduledEvaluations(db,reviewer)).runs[0];
  assert.equal(completed.status,'completed');
  assert.equal(completed.result.status,'complete');
  const {rows}=await db.query('SELECT payload FROM lab_backtest_batches WHERE id=$1',[completed.result.id]);
  assert.deepEqual(rows[0].payload.configuration.strategies,['momentum']);
  assert.equal(rows[0].payload.configuration.queries[0].end,session);
  assert.equal(rows[0].payload.datasetId,completed.result.datasetId);
  assert.equal(rows[0].payload.rows.length,1);
  assert.deepEqual(rows[0].payload.scheduledEvaluation.signal,{
   version:1,symbol:settings.symbol,strategy:'momentum',strategyVersion:'1.0.0',flat:'buy',holding:'hold'
  });

  const nextSession=new Date('2049-08-02T15:00:00Z');
  await db.query(`INSERT INTO lab_market_sessions(session_date,open_at,close_at,source) VALUES
    ('2049-08-02','2049-08-02T13:30Z','2049-08-02T20:00Z','fixture')`);
  await db.query(`INSERT INTO lab_market_calendar_ranges(start_date,end_date) VALUES('2049-08-01','2049-08-01')`);
  const book=await createPaperBook(db,{tenantId,name:'Signal fixture',capital:'10000.00',now:nextSession});
  const scope={tenantId,bookId:book.id,actorId:trader.id};
  const quotes={[settings.symbol]:{price:'100.00',at:nextSession.toISOString()}};
  const proposal={evidenceId:completed.result.id,shares:1,limitPrice:'100.00',quotes,now:nextSession};
  assert.equal((await proposeFromPaperSignal(db,{...scope,tenantId:outsider.tenantId},proposal)).reason,'SIGNAL_NOT_FOUND');
  assert.equal((await proposeFromPaperSignal(db,scope,{...proposal,now})).reason,'SIGNAL_SESSION_EXPIRED');
  assert.equal((await proposeFromPaperSignal(db,scope,proposal)).reason,'HALTED');
  await setPaperHalt(db,{...scope,actorId:approver.id,halted:false,reason:'Fixture'});
  await markPaperBook(db,{...scope,actorId:approver.id,now:nextSession,clock:()=>nextSession,loadQuotes:async()=>({})});
  const results=await Promise.all([proposeFromPaperSignal(db,scope,proposal),proposeFromPaperSignal(other,scope,proposal)]);
  assert.deepEqual(results[0],results[1]);
  const {id:orderId}=results[0];
  assert.match(orderId,/^signal-/);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM lab_paper_order_events WHERE book_id=$1 AND order_id=$2",[book.id,orderId])).rows[0].count,1);
  await assert.rejects(decideOrder(db,{...scope,id:orderId,decision:'approved',reason:'Fixture'}),/Independent approval required/);
  await decideOrder(db,{...scope,actorId:approver.id,id:orderId,decision:'approved',reason:'Fixture'});
  assert.equal((await simulateApprovedOrder(db,{...scope,id:orderId,quotes:{},now:nextSession})).reason,'STALE_QUOTE');
  assert.equal((await simulateApprovedOrder(db,{...scope,id:orderId,quotes,now:nextSession})).state,'simulated');
  assert.equal((await proposeFromPaperSignal(db,scope,proposal)).state,'simulated');
  const saved=(await db.query('SELECT payload FROM lab_paper_orders WHERE book_id=$1 AND id=$2',[book.id,orderId])).rows[0];
  assert.equal(saved.payload.signalEvidence,proposal.evidenceId);

  const blockedBook=await createPaperBook(db,{tenantId,name:'Mapped signal fixture',capital:'10000.00',now:nextSession});
  const blockedScope={...scope,bookId:blockedBook.id};
  await db.query('INSERT INTO lab_paper_broker_accounts(tenant_id,book_id,account_id) VALUES($1,$2,$3)',
   [tenantId,blockedBook.id,crypto.randomUUID()]);
  assert.equal((await proposeFromPaperSignal(db,blockedScope,proposal)).reason,'SIGNAL_INTERNAL_ONLY');
  await reviewStrategy(db,{tenantId,actorId:reviewer.id,id:'momentum',version:'1.0.0',to:'retired',evidence:'Retired after evidence'});
  assert.equal((await proposeFromPaperSignal(db,blockedScope,proposal)).reason,'STRATEGY_APPROVAL_CHANGED');

  await saveScheduledEvaluation(db,reviewer,{...settings,strategy:'trend'});
  const retired=await queueScheduledEvaluation(db,reviewer,{now});
  assert.equal(await first.tick(retired.id),true);
  await reviewStrategy(db,{tenantId,actorId:reviewer.id,id:'trend',version:'1.0.0',to:'retired',evidence:'Retired before publication'});
  await advanceScheduledEvaluation(other,reviewer,retired.id,options);
  const blocked=(await inspectScheduledEvaluations(db,reviewer)).runs.find(run=>run.id===retired.id);
  assert.deepEqual(blocked.result,{status:'blocked',reason:'STRATEGY_APPROVAL_CHANGED'});
  await saveScheduledEvaluation(db,reviewer,{...settings,strategy:'trend',enabled:false});
  assert.equal((await inspectScheduledEvaluations(db,reviewer)).settings.enabled,false);
  assert.equal(reads,2);
 }finally{await Promise.all([db.close(),other.close()])}
});

import {closeValuationCronEnabled,setCloseValuationSchedule,tickCloseValuations} from '../lib/paper-close-valuations.mjs';
test('end-of-day valuation retries missing prices and values the reconciled ledger as of an early close',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const db=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 const otherDb=createPostgresDatabase(new pg.Pool({connectionString:process.env.TEST_DATABASE_URL}));
 try{
  const {tenantId}=await seedRoleFixtures(db);
  const operator=await fixtureActor(db,'risk-admin','risk.manage');
  const otherTenant=tenantId+'-opted-out';
  await db.query('INSERT INTO lab_tenants(id,name) VALUES($1,$1)',[otherTenant]);
  const opened=new Date('2024-11-29T14:35:00Z');
  const book=await createPaperBook(db,{tenantId,name:'Early close',capital:'10000.00',now:opened});
  const untouched=await createPaperBook(db,{tenantId:otherTenant,name:'Opted out',capital:'500.00',now:opened});
  const scope={tenantId,bookId:book.id};
  await assert.rejects(setCloseValuationSchedule(db,{...scope,tenantId:otherTenant},true));
  assert.equal(closeValuationCronEnabled({VERCEL_ENV:'preview',LAB_PAPER_CLOSE_VALUATIONS_ENABLED:'1'}),false);
  assert.equal(closeValuationCronEnabled({VERCEL_ENV:'production'}),false);
  assert.deepEqual(await tickCloseValuations(db,{loadCalendar:async()=>assert.fail('Opted-out books must not fetch')}),{inspected:0,recorded:0,waiting:0,errors:0});
  await setCloseValuationSchedule(db,scope,true);
  await db.query('UPDATE lab_paper_books SET created_at=$2 WHERE id=ANY($1::text[])',[[book.id,untouched.id],opened]);
  await db.query('UPDATE lab_paper_books SET close_valuation_since=$2 WHERE id=$1',[book.id,opened]);
  await setPaperHalt(db,{...scope,actorId:operator.id,halted:false,reason:'Fixture'});
  const buy={symbol:'AAPL',side:'buy',shares:10,price:'100.00'};
  await recordSimulatedFill(db,{...scope,fill:{...buy,id:'before',effectiveAt:'2024-11-29T15:00:00.000Z'}});
  await recordSimulatedFill(db,{...scope,fill:{...buy,id:'reversed',effectiveAt:'2024-11-29T15:30:00.000Z'}});
  await setPaperHalt(db,{...scope,actorId:operator.id,halted:true,reason:'Fixture'});
  await reversePaperFill(db,{...scope,fillId:'reversed',actorId:operator.id,reason:'Before close',now:new Date('2024-11-29T17:59:00Z')});
  await setPaperHalt(db,{...scope,actorId:operator.id,halted:false,reason:'Fixture'});
  await recordSimulatedFill(db,{...scope,fill:{...buy,id:'after',effectiveAt:'2024-12-02T15:00:00.000Z'}});
  await setPaperHalt(db,{...scope,actorId:operator.id,halted:true,reason:'Fixture'});
  await reversePaperFill(db,{...scope,fillId:'after',actorId:operator.id,reason:'After close',now:new Date('2024-12-02T16:00:00Z')});
  await reversePaperFill(db,{...scope,fillId:'before',actorId:operator.id,reason:'After close',now:new Date('2024-12-02T16:05:00Z')});
  const calendar=async()=>[{date:'2024-11-29',open:'09:30',close:'13:00'}];
  const bar=(t,c)=>({t,c});
  const spy=bar('2024-11-29T17:58:00Z',500);
  const options={now:new Date('2024-11-30T03:00:00Z'),loadCalendar:calendar,
   loadBars:async(_db,symbols,window)=>{
    assert.deepEqual(symbols,['AAPL','SPY']);
    assert.deepEqual(window,{start:'2024-11-29T17:30:00.000Z',end:'2024-11-29T17:59:59.999Z'});
    return {bars:{SPY:[spy]},next_page_token:null};
   }};
  assert.equal((await tickCloseValuations(db,{...options,now:new Date('2024-11-29T18:14:00Z'),loadBars:async()=>assert.fail('Before provider delay')})).inspected,0);
  assert.equal((await tickCloseValuations(db,options)).waiting,1);
  assert.deepEqual(await portfolioValuations(db,scope),[]);
  const loads=[];
  const recovery={...options,now:new Date('2024-11-30T03:30:00Z'),loadBars:async()=>{
   loads.push(true);
   return {bars:{AAPL:[bar('2024-11-29T17:59:00Z',110),bar('2024-11-29T17:53:00Z',109)],SPY:[spy]},next_page_token:null};
  }};
  const outcomes=await Promise.all([tickCloseValuations(otherDb,recovery),tickCloseValuations(db,recovery)]);
  assert.equal(outcomes.reduce((sum,outcome)=>sum+outcome.recorded,0),1);
  assert.equal(loads.length,1);
  const [point]=await portfolioValuations(db,scope);
  assert.equal(point.cash_minor,'900000');
  assert.equal(point.equity_minor,'1010000');
  assert.equal(point.benchmark_minor,'50000');
  assert.equal(point.session_date,'2024-11-29');
  assert.equal(point.observed_at.toISOString(),'2024-11-29T18:00:00.000Z');
  assert.equal(point.price_source,'alpaca:iex:raw:1min');
  assert.ok(point.recorded_at);
  assert.deepEqual(point.positions,[{symbol:'AAPL',shares:'10',valueMinor:'110000',quoteAt:'2024-11-29T17:59:00.000Z'}]);
  assert.equal(quoteSnapshotStatus(point,'900000',[{symbol:'AAPL',shares:'10'}],new Date('2024-11-29T18:00:30Z')),'session-close');
  assert.deepEqual(await portfolioValuations(db,{tenantId:otherTenant,bookId:book.id}),[]);
  assert.deepEqual(await portfolioValuations(db,{tenantId:otherTenant,bookId:untouched.id}),[]);
  assert.equal((await db.query('SELECT 1 FROM lab_paper_risk_marks WHERE book_id=$1',[book.id])).rowCount,0);
  assert.equal((await tickCloseValuations(db,recovery)).inspected,0);
  await setCloseValuationSchedule(db,scope,false);
  assert.equal((await tickCloseValuations(db,{loadCalendar:async()=>assert.fail('Paused books must not fetch')})).inspected,0);
 }finally{await Promise.all([db.close(),otherDb.close()]);}
});

import { loadPractice, recentPracticeFills, savePractice, savePracticeTrade } from '../lib/practice-store.mjs';

test('practice persists progress, isolates accounts, and rejects concurrent stale writes', { skip: !process.env.TEST_DATABASE_URL }, async () => {
 const db = createPostgresDatabase(new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL }));
 try {
  await migrateLab(db);
  const owner = crypto.randomUUID().replaceAll('-', '').repeat(2);
  const other = crypto.randomUUID().replaceAll('-', '').repeat(2);
  const start = { revision: 0, action: { type: 'start', id: 'first-trade' } };
  const starts = await Promise.all([savePractice(db, owner, start), savePractice(db, owner, start)]);
  assert.deepEqual(starts.map(result => result.status).sort(), [200, 409]);
  const buy = { revision: 1, action: { type: 'buy', quantity: 1 } };
  const buys = await Promise.all([savePractice(db, owner, buy), savePractice(db, owner, buy)]);
  assert.deepEqual(buys.map(result => result.status).sort(), [200, 409]);
  assert.equal((await loadPractice(db, owner)).account.cash, 9_990_000);
  assert.equal((await loadPractice(db, other)).account.cash, 10_000_000);
  const historical = [start.action, buy.action, { type: 'advance' }, { type: 'finish' }];
  const imported = await savePractice(db, other, { revision: 0, import: historical });
  assert.equal(imported.status, 200);
  assert.equal(imported.account.cash, 999_500);
  assert.equal((await savePractice(db, other, { revision: 4, import: historical })).status, 409);
  assert.equal((await savePractice(db, owner, { revision: 2, action: buy.action })).status, 422);
 } finally {
  await db.close();
 }
});

test('market orders share legacy lesson cash and retain immutable receipts', { skip: !process.env.TEST_DATABASE_URL }, async () => {
 const db = createPostgresDatabase(new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL }));
 try {
  await migrateLab(db);
  const owner = crypto.randomUUID().replaceAll('-', '').repeat(2);
  const other = crypto.randomUUID().replaceAll('-', '').repeat(2);
  const lesson = action => ({ revision: action.type === 'advance' ? 3 : 4, action });
  const log = [{ type: 'start', id: 'first-trade' }, { type: 'buy', quantity: 1 }];
  await db.query('INSERT INTO lab_practice_accounts (owner_hash,actions) VALUES ($1,$2)', [owner, JSON.stringify(log)]);
  const order = { id: crypto.randomUUID(), revision: 2, instrumentId: 'crypto:btc-usd', side: 'buy', budgetCents: 50_000 };
  const quote = {
   instrumentId: order.instrumentId, priceUsd: '100000', quantityIncrementAtoms: '1',
   source: 'Fixture', observationId: 'btc-quote-1',
   observedAt: '2026-11-28T12:00:00Z', filledAt: '2026-11-28T12:00:01Z'
  };
  const results = await Promise.all([
   savePracticeTrade(db, owner, order, quote),
   savePracticeTrade(db, owner, order, quote)
  ]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.deepEqual(results[0].receipt, results[1].receipt);
  assert.equal(results[0].receipt.quantityAtoms, '500000');
  assert.equal(results[0].account.cash, 940_000);

  const advance = await savePractice(db, owner, lesson({ type: 'advance' }));
  assert.equal(advance.status, 200);
  assert.equal((await savePractice(db, owner, { revision: 4, action: { type: 'sell', quantity: 1 } })).status, 422);
  const finish = await savePractice(db, owner, lesson({ type: 'finish' }));
  assert.equal(finish.account.cash, 949_500);
  assert.equal(finish.account.receipts[0].cash, 999_500);
  assert.equal(finish.account.receipts[0].trades.length, 2);
  assert.deepEqual((await loadPractice(db, owner)).account, finish.account);

  const retry = await savePracticeTrade(db, owner, order, null);
  assert.deepEqual(retry.receipt, results[0].receipt);
  assert.equal((await savePracticeTrade(db, owner, { ...order, budgetCents: 10_000 }, quote)).status, 409);
  assert.equal((await loadPractice(db, other)).account.cash, 10_000_000);
  const raceOrder = { ...order, revision: 1, budgetCents: 9_995_000 };
  assert.equal((await savePractice(db, other, { revision: 0, action: log[0] })).status, 200);
  const racing = await Promise.all([
   savePracticeTrade(db, other, raceOrder, quote),
   savePractice(db, other, { revision: 1, action: log[1] })
  ]);
  assert.deepEqual(racing.map(result => result.status).sort(), [200, 409]);
  const racedAccount = (await loadPractice(db, other)).account;
  assert.equal(racedAccount.cash, racing[0].status === 200 ? 5_000 : 9_990_000);
  assert.equal((await db.query('SELECT count(*)::int AS total FROM lab_practice_fills WHERE owner_hash=$1', [owner])).rows[0].total, 1);
  await assert.rejects(db.query('UPDATE lab_practice_fills SET receipt=receipt WHERE owner_hash=$1', [owner]));
  await assert.rejects(db.query('UPDATE lab_practice_accounts SET actions=actions WHERE owner_hash=$1', [owner]));

  const sell = { ...order, id: crypto.randomUUID(), revision: 5, side: 'sell', sellAll: true };
  const sold = await savePracticeTrade(db, owner, sell, { ...quote, priceUsd: '110000', observationId: 'btc-quote-2' });
  assert.equal(sold.status, 200);
  assert.equal(sold.account.cash, 1_004_500);
  assert.deepEqual(sold.account.positions, []);
  assert.equal((await savePracticeTrade(db, owner, order, null)).receipt.priceUsd, '100000');
 } finally {
  await db.close();
 }
});

test('one persisted account holds stock, crypto and property through updated valuations', { skip: !process.env.TEST_DATABASE_URL }, async () => {
 const db = createPostgresDatabase(new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL }));
 try {
  await migrateLab(db);
  const owner = crypto.randomUUID().replaceAll('-', '').repeat(2);
  const instruments = [
   ['stock:aapl', '200', '100000000'],
   ['crypto:btc-usd', '100000', '1'],
   ['property:fixture', '400000', '1']
  ];
  const observedAt = '2026-11-27T17:00:00Z';
  for (const [revision, [instrumentId, priceUsd, quantityIncrementAtoms]] of instruments.entries()) {
   const filled = await savePracticeTrade(db, owner, {
    id: crypto.randomUUID(), instrumentId, revision, side: 'buy', budgetCents: 100_000
   }, {
    instrumentId, priceUsd, quantityIncrementAtoms, source: 'Fixture',
    observationId: instrumentId + ':first', observedAt, filledAt: observedAt
   });
   assert.equal(filled.status, 200);
  }
  const { account } = await loadPractice(db, owner);
  assert.equal(account.cash, 9_700_000);
  assert.deepEqual(account.positions.map(item => item.quantityAtoms), ['500000000', '1000000', '250000']);

  await db.query('INSERT INTO lab_practice_property_marks (instrument_id,observed_at,payload) VALUES ($1,$2,$3),($1,$4,$5)',
   ['property:fixture', observedAt, { price: 400000 }, '2026-11-28T17:00:00Z', { price: 440000 }]);
  const mark = (await db.query('SELECT payload FROM lab_practice_property_marks WHERE instrument_id=$1 ORDER BY observed_at DESC LIMIT 1', ['property:fixture'])).rows[0];
  assert.equal(mark.payload.price, 440000);
  const fills = await recentPracticeFills(db, owner);
  assert.equal(fills[0].priceUsd, '400000');
  assert.equal(fills[0].totalCents, 100_000);
 } finally {
  await db.close();
 }
});

test('RentCast enforces a shared rolling quota and per-resource retry cooldown', { skip: !process.env.TEST_DATABASE_URL }, async () => {
 const { reserveRentCastRequest } = await import('../lib/practice-pricing.mjs');
 const db = createPostgresDatabase(new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL }));
 try {
  await migrateLab(db);
  const property = 'test-rentcast-' + crypto.randomUUID();
  const claims = await Promise.all([
   reserveRentCastRequest(db, property, 'avm/value'),
   reserveRentCastRequest(db, property, 'avm/value')
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await reserveRentCastRequest(db, property, 'properties'), true);

  await db.query(
   "INSERT INTO lab_practice_rentcast_requests (instrument_id,resource) SELECT $1,'fixture' FROM generate_series(1,47)",
   [property]
  );
  const finalSlots = await Promise.all([
   reserveRentCastRequest(db, property + '-a', 'avm/value'),
   reserveRentCastRequest(db, property + '-b', 'avm/value')
  ]);
  assert.equal(finalSlots.filter(Boolean).length, 1);
  assert.equal(await reserveRentCastRequest(db, property + '-c', 'properties'), false);
  await db.query(
   "UPDATE lab_practice_rentcast_requests SET requested_at=now()-interval '32 days' WHERE instrument_id=$1 AND resource='fixture'",
   [property]
  );
  assert.equal(await reserveRentCastRequest(db, property + '-c', 'properties'), true);
 } finally {
  await db.close();
 }
});
