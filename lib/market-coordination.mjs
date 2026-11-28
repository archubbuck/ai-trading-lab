import {randomUUID} from 'node:crypto';
export async function withMarketLease(db,key,operation,{waitMs=10000,leaseMs=120000,signal}={}){
 if(!db)return operation();
 const owner=randomUUID(),deadline=Date.now()+waitMs;
 while(true){
  signal?.throwIfAborted();
  const r=await db.query("INSERT INTO lab_market_leases(key,owner,expires_at) VALUES($1,$2,clock_timestamp()+($3::int*interval '1 millisecond')) ON CONFLICT(key) DO UPDATE SET owner=EXCLUDED.owner,expires_at=EXCLUDED.expires_at WHERE lab_market_leases.expires_at<=clock_timestamp() RETURNING owner",[key,owner,leaseMs]);
  if(r.rows.length)break;
  if(Date.now()>=deadline)throw Error('Market request in progress; retry later');
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 try{return await operation()}finally{await db.query('DELETE FROM lab_market_leases WHERE key=$1 AND owner=$2',[key,owner])}
}
export async function providerGuard(db,provider,operation){
 if(!db)return operation();
 return withMarketLease(db,'provider:'+provider,async()=>{
  const r=await db.query('SELECT failures,open_until>clock_timestamp() AS blocked FROM lab_provider_health WHERE provider=$1',[provider]);
  if(r.rows[0]?.blocked)throw Error('Market provider temporarily unavailable');
  try{const result=await operation();await db.query("INSERT INTO lab_provider_health(provider,failures) VALUES($1,0) ON CONFLICT(provider) DO UPDATE SET failures=0,open_until=NULL,updated_at=now()",[provider]);return result}
  catch(error){if(error?.retryable===true||error?.rateLimited===true)await db.query("INSERT INTO lab_provider_health(provider,failures,open_until) VALUES($1,1,CASE WHEN $2::boolean THEN now()+interval '1 minute' END) ON CONFLICT(provider) DO UPDATE SET failures=lab_provider_health.failures+1,open_until=CASE WHEN $2::boolean OR lab_provider_health.failures>=2 THEN now()+interval '1 minute' ELSE NULL END,updated_at=now()",[provider,error.rateLimited===true]);throw error}
 },{waitMs:10000});
}
