import {withMarketLease} from './market-coordination.mjs';
import {artifactSha256} from '@accelerate/data/provenance';
import {createPostgresProvenanceStore} from '@accelerate/data/provenance/postgres';
import {createPostgresTimeSeriesStore} from '@accelerate/data/time-series/postgres';
import {alignBars} from './market-data.mjs';
const scope='market-data';
const keyFor=q=>JSON.stringify([q.symbol,q.benchmark,q.start,q.end,'iex','split','1Day']);
const inFlight=new WeakMap();
export async function historicalDataset(db,query,load,now=new Date()){
 if(!db)return load();
 let pending=inFlight.get(db);if(!pending){pending=new Map();inFlight.set(db,pending)}
 const key=keyFor(query);if(pending.has(key))return pending.get(key);
 const task=withMarketLease(db,'dataset:'+await digest(key),()=>readOrLoad(db,query,load,now));pending.set(key,task);
 try{return await task}finally{if(pending.get(key)===task)pending.delete(key)}
}
async function readOrLoad(db,query,load,now){
  if(!db)return load();
  const key=keyFor(query);
  const existing=(await db.query('SELECT id,payload,retrieved_at FROM lab_datasets WHERE query_key=$1 AND retrieved_at >= $2 ORDER BY retrieved_at DESC LIMIT 1',[key,new Date(now.getTime()-86400000).toISOString()])).rows[0];
  if(existing){await verifyDataset(existing.id,existing.payload);return {...existing.payload,datasetId:existing.id,cacheHit:true,retrievedAt:new Date(existing.retrieved_at).toISOString()}}
  const data=await load();
  alignBars(data.bars,data.benchmark);
  const payload={source:'Alpaca',feed:data.feed,adjustment:data.adjustment,symbol:data.symbol,benchmarkSymbol:data.benchmarkSymbol,requestedStart:data.requestedStart,requestedEnd:data.requestedEnd,bars:data.bars,benchmark:data.benchmark};
  const id=await digest(payload);
  const stamp=now.toISOString();
  // Snapshot payload is authoritative; time-series index is derived and can be rebuilt.
  const ts=createPostgresTimeSeriesStore(db,scope);
  for(const [name,bars] of [[data.symbol,data.bars],[data.benchmarkSymbol,data.benchmark]])await ts.ingest('iex:split:'+name+':'+id,bars.map(b=>({at:Date.parse(b.date),value:b.close,metadata:{open:b.open,high:b.high,low:b.low,volume:b.volume}})),{duplicates:'ignore',outOfOrder:'allow'});
  const provenance=createPostgresProvenanceStore(db,scope);
  const retrievedAt=await db.transaction(async tx=>{
    const inserted=await tx.query('INSERT INTO lab_datasets(id,query_key,retrieved_at,payload) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id',[id,key,stamp,JSON.stringify(payload)]);
    if(inserted.rowCount)await provenance.bind(tx).recordArtifact({id:'alpaca-dataset',version:id,sha256:id,retrievedAt:stamp,source:'https://data.alpaca.markets/v2/stocks/bars',metadata:{feed:'iex',adjustment:'split',symbol:data.symbol,benchmark:data.benchmarkSymbol,start:query.start,end:query.end}});
    else await tx.query('UPDATE lab_datasets SET retrieved_at=$2 WHERE id=$1',[id,stamp]);
    return stamp;
  });
  return {...payload,datasetId:id,cacheHit:false,retrievedAt};
}
function canonical(x){if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));return x}
export const digest=x=>artifactSha256(JSON.stringify(canonical(x)));
async function verifyDataset(id,payload){if(await digest(payload)!==id)throw Error('Cached market dataset integrity check failed');alignBars(payload.bars,payload.benchmark)}
