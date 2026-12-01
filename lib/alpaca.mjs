import {providerGuard} from './market-coordination.mjs';
import {createHttpClient} from '@accelerate/http/client';
import {retry} from '@accelerate/http/resilience';
import {createRateLimiter} from '@accelerate/http/rate-limit';
import {createMemoryQuotaStore} from '@accelerate/http/rate-limit/memory';
import {normalizeQuery,fetchHistorical} from './market-data.mjs';
import {createPostgresQuotaStore} from '@accelerate/http/rate-limit/postgres';
import {runtimeDb} from './db.mjs';
import {historicalDataset} from './datasets.mjs';
import {coverage,exchangeCalendar} from './exchange-calendar.mjs';
const localLimiter=createRateLimiter(createMemoryQuotaStore());
export async function alpacaHistory(input, signal) {
  const query=normalizeQuery(input);
  const db=runtimeDb();
  const load=()=>providerGuard(db,'alpaca',()=>fetchProvider(query,signal,db));
  if(!db)return load();
  const sessions=await exchangeCalendar(db,query.start,query.end,(start,end)=>alpacaCalendar(start,end,signal,db));
  const checkCoverage=data=>{
    const {missing,unexpected}=coverage(data.bars,sessions);
    if(missing.length||unexpected.length)throw Error('Historical IEX coverage differs from the exchange calendar.');
    return data;
  };
  const data=await historicalDataset(db,query,async()=>checkCoverage(await load()));
  return data.cacheHit?checkCoverage(data):data;
}
export async function alpacaIncremental(query,signal,db=runtimeDb()){
 if(!db)throw Error('Persistent database required');
 if(!/^[A-Z][A-Z0-9.-]{0,9}$/.test(query.symbol)||!/^[A-Z][A-Z0-9.-]{0,9}$/.test(query.benchmark)||!/^\d{4}-\d{2}-\d{2}$/.test(query.start)||!/^\d{4}-\d{2}-\d{2}$/.test(query.end)||query.start>query.end||query.end>=new Date().toISOString().slice(0,10)||(Date.parse(query.end)-Date.parse(query.start))>31*86400000)throw Error('Invalid incremental request');
 return providerGuard(db,'alpaca',()=>fetchProvider(query,signal,db,true));
}
function fetchProvider(query,signal,db,incremental=false){
 return withAlpacaData(db,signal,(send,options)=>fetchHistorical(query,send,{...options,incremental}));
}

async function withAlpacaData(db,signal,request){
  const limiter=db?createRateLimiter(createPostgresQuotaStore(db)):localLimiter;
  const key=process.env.ALPACA_API_KEY_ID, secret=process.env.ALPACA_API_SECRET_KEY;
  if(!key||!secret)throw new Error('Alpaca credentials are not configured on the server.');
  const base=process.env.ALPACA_DATA_BASE_URL??'https://data.alpaca.markets';
  if(base!=='https://data.alpaca.markets')throw new Error('Invalid Alpaca market data host');
  const feed=process.env.ALPACA_DATA_FEED??'iex';
  if(feed!=='iex')throw new Error('This application is configured for the free IEX feed only.');
  const client=createHttpClient({baseUrl:base,timeoutMs:7000,maxResponseBytes:2000000,fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})});
  const deadline=AbortSignal.timeout(25000);
  const combined=signal?AbortSignal.any([signal,deadline]):deadline;
  const send=async(url,signal)=>retry(async()=>{
    const permit=await limiter.consume({partition:'alpaca',rules:[{scope:'historical',algorithm:'sliding-window',limit:150,periodMs:60000}]});
    if(!permit.allowed)throw new Error('Market data request limit reached. Retry later.');
    let response;
    try{response=await client.send({method:'GET',url,signal,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json'}});}
    catch{const e=new Error('Market data transport failed.');e.retryable=!signal?.aborted;throw e}
    if(response.status===401||response.status===403)throw new Error('Alpaca credentials or market data permission rejected.');
    if(response.status===429){const e=new Error('Alpaca rate limit reached; retry later.');e.rateLimited=true;throw e}
    if(response.status!==200){const e=new Error('Alpaca market data request failed ('+response.status+').');e.retryable=response.status>=500;throw e}
    return response.body;
  },{attempts:2,baseDelayMs:500,maxDelayMs:1000,signal,shouldRetry:e=>e?.retryable===true});
  return request(send,{feed,signal:combined});
}

// Raw IEX bars preserve the price scale of the actual simulated shares.
export async function alpacaClosingBars(db,symbols,{start,end},signal){
 if(!db||!symbols.length||symbols.length>9||symbols.some(symbol=>!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)))throw Error('Invalid closing bar universe');
 return providerGuard(db,'alpaca',()=>withAlpacaData(db,signal,(send,options)=>{
  const query=new URLSearchParams({
   symbols:symbols.join(','),start,end,timeframe:'1Min',feed:options.feed,adjustment:'raw',limit:'1000'
  });
  return send('/v2/stocks/bars?'+query,options.signal);
 }));
}

// Calendar requests are read-only; the host is hardcoded to the Alpaca paper service.
export async function alpacaCalendar(start,end,signal,db=runtimeDb()){
 if(!db)throw Error('Persistent database required');
 const key=process.env.ALPACA_API_KEY_ID,secret=process.env.ALPACA_API_SECRET_KEY;
 if(!key||!secret)throw Error('Alpaca credentials unavailable');
 const limiter=createRateLimiter(createPostgresQuotaStore(db));
 const permit=await limiter.consume({partition:'alpaca',rules:[{scope:'historical',algorithm:'sliding-window',limit:150,periodMs:60000}]});
 if(!permit.allowed)throw Error('Market data request limit reached');
 const client=createHttpClient({baseUrl:'https://paper-api.alpaca.markets',timeoutMs:7000,maxResponseBytes:2000000,fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})});
 const response=await client.send({method:'GET',url:'/v2/calendar?'+new URLSearchParams({start,end}),signal,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json'}});
 if(response.status===401||response.status===403)throw Error('Alpaca calendar permission rejected.');
 if(response.status!==200)throw Error('Exchange calendar unavailable');
 return response.body;
}

// Read-only instrument eligibility lookup through the paper endpoint.
export async function alpacaAsset(symbol, signal, db=runtimeDb()){
 if(!db||!(/^[A-Z][A-Z0-9.-]{0,9}$/).test(symbol))throw Error('Invalid asset request');
 const response=await requestAlpacaAssets('/v2/assets/'+encodeURIComponent(symbol),db,{signal,maxResponseBytes:20000});
 if(response.status===404)return null;
 if(response.status!==200)throw Error('Asset directory unavailable');
 return response.body;
}

// Public reference data uses the same read-only paper endpoint and quota as asset eligibility.
export async function alpacaStockAssets() {
 const response=await requestAlpacaAssets('/v2/assets?status=active&asset_class=us_equity',runtimeDb(),{maxResponseBytes:16000000});
 if(response.status!==200)throw Error('Stock directory unavailable');
 return response.body;
}

async function requestAlpacaAssets(url,db,{signal,maxResponseBytes}) {
 const limiter=db?createRateLimiter(createPostgresQuotaStore(db)):localLimiter;
 const key=process.env.ALPACA_API_KEY_ID,secret=process.env.ALPACA_API_SECRET_KEY;
 if(!key||!secret)throw Error('Alpaca credentials unavailable');
 const permit=await limiter.consume({partition:'alpaca',rules:[{scope:'historical',algorithm:'sliding-window',limit:150,periodMs:60000}]});
 if(!permit.allowed)throw Error('Market data request limit reached');
 const client=createHttpClient({baseUrl:'https://paper-api.alpaca.markets',timeoutMs:7000,maxResponseBytes,fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})});
 return client.send({method:'GET',url,signal,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json'}});
}

export function alpacaStockPrices(symbol,{start,end}) {
 const db=runtimeDb();
 return providerGuard(db,'alpaca',()=>withAlpacaData(db,undefined,async(send,{feed,signal})=>{
  const query=new URLSearchParams({timeframe:'1Day',start,end,feed,adjustment:'split',limit:'100'});
  const response=await send('/v2/stocks/'+encodeURIComponent(symbol)+'/bars?'+query,signal);
  if(!response||response.next_page_token||(response.bars!==null&&!Array.isArray(response.bars)))throw Error('Incomplete stock price history');
  return response.bars??[];
 }));
}

export function practiceAlpacaData(db, kind, symbol, history, signal) {
 const path = kind === 'stock' ? '/v2/stocks' : '/v1beta3/crypto/us';
 return providerGuard(db,'alpaca',()=>withAlpacaData(db,signal,async (send, options)=>{
  const query = new URLSearchParams({symbols: symbol});
  if(kind === 'stock') query.set('feed', options.feed);
  if(history){
   query.set('timeframe', '1Day');
   query.set('start', history.start);
   query.set('end', history.end);
   query.set('limit', '100');
  }
  const endpoint = history ? '/bars' : kind === 'stock' ? '/quotes/latest' : '/latest/quotes';
  return send(path + endpoint + '?' + query, options.signal);
 }));
}
