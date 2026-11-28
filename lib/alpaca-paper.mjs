import {createHash} from 'node:crypto';
import {createHttpClient} from '@accelerate/http/client';
import {cents} from './paper-accounting.mjs';
export const PAPER_HOST='https://paper-api.alpaca.markets';
export function paperClientOrderId(bookId,orderId){return 'lab-'+createHash('sha256').update(JSON.stringify([bookId,orderId])).digest('hex').slice(0,40)}
export function paperOrderPayload(order,clientOrderId){
 if(!/^[A-Z][A-Z0-9.-]{0,9}$/.test(order?.symbol)||!['buy','sell'].includes(order.side)||!Number.isSafeInteger(order.shares)||order.shares<1||order.shares>1000000||cents(order.limitPrice)<=0n||!/^lab-[a-f0-9]{40}$/.test(clientOrderId))throw Error('Invalid paper order');
 return {symbol:order.symbol,side:order.side,qty:String(order.shares),type:'limit',time_in_force:'day',limit_price:order.limitPrice,extended_hours:false,client_order_id:clientOrderId};
}
export function createPaperBroker({env=process.env,transport}={}){
 if(env.LAB_EXTERNAL_PAPER_ENABLED!=='1'||env.VERCEL_ENV!=='production')throw Error('External paper execution disabled');
 if(env.ALPACA_TRADING_BASE_URL!==PAPER_HOST)throw Error('Paper-only broker host required');
 const key=env.ALPACA_PAPER_API_KEY_ID,secret=env.ALPACA_PAPER_API_SECRET_KEY,accountId=env.ALPACA_PAPER_ACCOUNT_ID;
 if(!key||!secret||!accountId)throw Error('Dedicated paper account configuration required');
 const client=transport??createHttpClient({baseUrl:PAPER_HOST,timeoutMs:7000,maxResponseBytes:2000000,fetch:(url,init)=>fetch(url,{...init,redirect:'error',cache:'no-store'})});
 const send=(method,url,body)=>client.send({method,url,headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret,accept:'application/json','content-type':'application/json'},...(body?{body}: {})});
 async function account(){const r=await send('GET','/v2/account');if(r.status!==200||r.body?.id!==accountId||r.body.status!=='ACTIVE'||r.body.trading_blocked!==false||r.body.account_blocked!==false)throw Error('Paper account verification failed');return r.body}
 async function lookup(clientId){if(!/^lab-[a-f0-9]{40}$/.test(clientId))throw Error('Invalid client order ID');const r=await send('GET','/v2/orders:by_client_order_id?'+new URLSearchParams({client_order_id:clientId}));if(r.status===404)return null;if(r.status!==200||r.body?.client_order_id!==clientId)throw Error('Paper order lookup unavailable');return r.body}
 async function submit(order,clientId){await account();const payload=paperOrderPayload(order,clientId);const existing=await lookup(clientId);if(existing)return existing;
 // A submission error is ambiguous. Do not retry POST automatically.
 try{const r=await send('POST','/v2/orders',payload);if([200,201].includes(r.status)&&r.body?.client_order_id===clientId)return r.body;}catch{}
 throw Error('Paper submission outcome unknown; reconcile by client order ID');
 }
 async function snapshot(){const a=await account();const p=await send('GET','/v2/positions');const o=await send('GET','/v2/orders?status=open&limit=100');if(p.status!==200||o.status!==200||!Array.isArray(p.body)||!Array.isArray(o.body)||o.body.length>=100)throw Error('Broker reconciliation unavailable');return {account:a,positions:p.body,openOrders:o.body}}
 return {account,lookup,submit,snapshot};
}
