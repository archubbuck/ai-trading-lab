import pg from 'pg';
import { test, expect } from '@playwright/test';
import { clerk } from '@clerk/testing/playwright';
import { createPostgresDatabase } from '@accelerate/data/postgres';
import { digest } from '../../lib/datasets.mjs';
import { advanceScheduledEvaluation, dispatchScheduledEvaluations } from '../../lib/scheduled-evaluations.mjs';
import { tickCloseValuations } from '../../lib/paper-close-valuations.mjs';
import { sessionDate } from '../../lib/paper-valuation.mjs';
import { baseURL, fixtureEmail, settings, tenantId } from './settings.mjs';

const dayMs=86_400_000;
const minuteMs=60_000;
const symbol='SWAAA';
const benchmark='SWBBB';
const strategy='momentum';
const version='1.0.0';
const books='/api/paper-books';
const schedules='/api/scheduled-evaluations';
const isoDay=stamp=>new Date(stamp).toISOString().slice(0,10);

async function signIn(browser,role) {
  const context=await browser.newContext({baseURL});
  const page=await context.newPage();
  await page.goto('/');
  await clerk.signIn({page,emailAddress:fixtureEmail(role)});
  return context.request;
}

async function post(account,path,data,status=200) {
  const response=await account.post(path,{headers:{origin:baseURL},data});
  const body=await response.json();
  expect(response.status(),JSON.stringify(body)).toBe(status);
  return body;
}

async function seedCalendar(db,now) {
  const today=sessionDate(now);
  const previous=isoDay(Date.parse(today)-dayMs);
  const open=new Date(+now-5*minuteMs);
  const close=new Date(Math.floor(+now/minuteMs)*minuteMs+30*minuteMs);
  await db.query(`
    INSERT INTO lab_market_sessions(session_date,open_at,close_at,source)
    VALUES($1,$2,$3,'Clerk fixture'),($4,$5,$6,'Clerk fixture')
  `,[today,open,close,previous,new Date(+now-30*60*minuteMs),new Date(+now-24*60*minuteMs)]);
  await db.query('INSERT INTO lab_market_calendar_ranges(start_date,end_date) VALUES($1,$2)',
    [isoDay(Date.parse(today)-9*dayMs),isoDay(Date.parse(today)+2*dayMs)]);
  await db.query('INSERT INTO lab_market_watch(symbol,last_session) VALUES($1,$3),($2,$3)',[symbol,benchmark,previous]);
  await db.query("INSERT INTO lab_daily_bars(symbol,feed,adjustment,session_date,payload) VALUES($1,'iex','split',$3,'{}'),($2,'iex','split',$3,'{}')",[symbol,benchmark,previous]);
  return {today,previous,close};
}

async function fixtureDataset(db,query) {
  const bars=[];
  for (let stamp=Date.parse(query.end);bars.length<480;stamp-=dayMs) {
    const date=new Date(stamp);
    if ((date.getUTCDay()>=1&&date.getUTCDay()<=5)||stamp===Date.parse(query.end)) {
      bars.unshift({date:isoDay(stamp),open:100+bars.length/2,close:101+bars.length/2});
    }
  }
  const benchmarkBars=bars.map(bar=>({...bar}));
  bars.at(-1).close=200;
  const payload={source:'Alpaca',feed:'iex',adjustment:'split',symbol:query.symbol,benchmarkSymbol:query.benchmarkSymbol,
    requestedStart:query.start,requestedEnd:query.end,bars,benchmark:benchmarkBars};
  const datasetId=await digest(payload);
  await db.query("INSERT INTO lab_datasets(id,query_key,retrieved_at,payload) VALUES($1,'clerk-fixture',now(),$2::jsonb)",[datasetId,JSON.stringify(payload)]);
  return {...payload,datasetId};
}

test('three Clerk accounts complete and replay an internal scheduled signal',async({browser})=>{
  test.setTimeout(120_000);
  const {databaseURL}=settings();
  const db=createPostgresDatabase(new pg.Pool({connectionString:databaseURL}));
  try {
    const reviewer=await signIn(browser,'strategy-reviewer');
    const trader=await signIn(browser,'paper-trader');
    const administrator=await signIn(browser,'risk-admin');
    const {today,previous,close}=await seedCalendar(db,new Date());
    const schedule={action:'save',symbol,benchmark,strategy,version,enabled:true};
    const evidence='Deterministic scheduled paper fixture';
    await post(trader,schedules,schedule,403);
    await post(reviewer,schedules,schedule,409);
    await post(reviewer,'/api/strategies',{id:strategy,version,from:'candidate',to:'validated',evidence});
    await post(reviewer,'/api/strategies',{id:strategy,version,from:'validated',to:'approved',evidence});
    expect((await post(reviewer,schedules,schedule)).settings.enabled).toBe(true);

    const dispatchAt=new Date(Date.parse(today)+16*60*minuteMs);
    expect(await dispatchScheduledEvaluations(db,dispatchAt)).toMatchObject({queued:1,errors:0});
    expect(await dispatchScheduledEvaluations(db,dispatchAt)).toMatchObject({queued:0,errors:0});
    const pending=(await (await reviewer.get(schedules)).json()).runs[0];
    expect(pending.session).toBe(previous);
    await advanceScheduledEvaluation(db,{tenantId},pending.id,{load:query=>fixtureDataset(db,query)});
    await advanceScheduledEvaluation(db,{tenantId},pending.id,{load:()=>{throw Error('A resumed evaluation must reuse its pinned dataset.');}});
    const run=(await (await reviewer.get(schedules)).json()).runs[0];
    expect(run).toMatchObject({status:'completed',result:{status:'complete'}});

    const {id:bookId}=await post(administrator,books,{action:'create',name:'Scheduled fixture',capital:'10000.00'},201);
    const proposal={action:'proposeSignal',bookId,evidenceId:run.result.id,shares:1,limitPrice:'100.00'};
    expect(await post(trader,books,proposal,409)).toMatchObject({reason:'HALTED'});
    await post(administrator,books,{action:'halt',bookId,halted:false,reason:evidence});
    expect(await post(administrator,books,{action:'mark',bookId})).toMatchObject({marked:true});
    await post(administrator,books,{action:'scheduleClose',bookId,enabled:true});
    const order=await post(trader,books,proposal,201);
    expect(order).toMatchObject({state:'proposed'});
    expect(await post(trader,books,proposal,201)).toEqual(order);
    const decision={action:'decide',bookId,id:order.id,decision:'approved',reason:evidence};
    await post(trader,books,decision,403);
    expect(await post(administrator,books,decision)).toMatchObject({state:'approved'});
    const simulation={action:'simulate',bookId,id:order.id};
    expect(await post(trader,books,simulation)).toMatchObject({state:'simulated'});
    expect(await post(trader,books,simulation)).toMatchObject({state:'simulated'});

    const closing={now:new Date(+close+16*minuteMs),loadBars:async()=>({
      bars:Object.fromEntries([symbol,'SPY'].map(ticker=>[ticker,[{t:new Date(+close-minuteMs).toISOString(),c:100}]]))
    })};
    expect(await tickCloseValuations(db,closing)).toMatchObject({recorded:1,errors:0});
    expect(await tickCloseValuations(db,closing)).toMatchObject({recorded:0,errors:0});
    const portfolio=await (await administrator.get(books+'?id='+bookId)).json();
    expect(portfolio).toMatchObject({externalExecution:false,cashMinor:'990000'});
    expect(portfolio.fills).toHaveLength(1);
    expect(portfolio.events.map(event=>event.action).sort()).toEqual(['approved','proposed','simulated']);
    const review=(await db.query("SELECT actor_id FROM lab_strategy_review_events WHERE tenant_id=$1 AND next_state='approved'",[tenantId])).rows[0];
    const {rows:orderEvents}=await db.query('SELECT action,actor_id FROM lab_paper_order_events WHERE book_id=$1',[bookId]);
    const actors=Object.fromEntries(orderEvents.map(event=>[event.action,event.actor_id]));
    expect(new Set([review.actor_id,actors.proposed,actors.approved]).size).toBe(3);
    expect(actors.simulated).toBe(actors.proposed);
  } finally {
    await db.close();
  }
});
