import {providerGuard} from './market-coordination.mjs';
import {createHttpClient} from '@accelerate/http/client';
import {retry} from '@accelerate/http/resilience';
import {createRateLimiter} from '@accelerate/http/rate-limit';
import {createMemoryQuotaStore} from '@accelerate/http/rate-limit/memory';
import {normalizeQuery,fetchHistorical} from './market-data.mjs';
import {createPostgresQuotaStore} from '@accelerate/http/rate-limit/postgres';
import {runtimeDb} from './db.mjs';
import {historicalDataset} from './datasets.mjs';
const localLimiter=createRateLimiter(createMemoryQuotaStore());
export async function alpacaHistory(input, signal) {
  const query=normalizeQuery(input);
  const db=runtimeDb();
  return historicalDataset(db,query,()=>providerGuard(db,'alpaca',()=>fetchProvider(query,signal,db)));
}
async function fetchProvider(query,signal,db){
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
  return fetchHistorical(query,send,{feed,signal:combined});
}
