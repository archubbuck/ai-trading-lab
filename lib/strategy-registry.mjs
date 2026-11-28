import {randomUUID} from 'node:crypto';
import {strategySpecs,canTransition} from './strategy-specs.mjs';
import {digest} from './datasets.mjs';
export async function ensureStrategies(db){
 for(const spec of strategySpecs){
  const hash=await digest(spec);
  await db.query('INSERT INTO lab_strategy_versions(id,version,spec,sha256) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT DO NOTHING',[spec.id,spec.version,JSON.stringify(spec),hash]);
  const row=(await db.query('SELECT spec,sha256 FROM lab_strategy_versions WHERE id=$1 AND version=$2',[spec.id,spec.version])).rows[0];
  if(!row||row.sha256!==hash||await digest(row.spec)!==hash)throw Error('Strategy version integrity mismatch');
 }
}
export async function listStrategies(db,tenantId){
 if(!tenantId)throw Error('Tenant required');
 await ensureStrategies(db);
 const r=await db.query("SELECT v.id,v.version,v.spec,v.sha256,COALESCE(r.state,'candidate') AS state FROM lab_strategy_versions v LEFT JOIN lab_strategy_review r ON r.strategy_id=v.id AND r.version=v.version AND r.tenant_id=$1 ORDER BY v.id,v.version",[tenantId]);
 return r.rows;
}
// Server-only review primitive. Caller must enforce scoped review permission.
export async function reviewStrategy(db,{tenantId,actorId,id,version,from,to,evidence}){
 if(!tenantId||!actorId||typeof evidence!=='string'||!evidence.trim()||evidence.length>1000)throw Error('Review evidence and actor required');
 await ensureStrategies(db);
 return db.transaction(async tx=>{
 await tx.query("INSERT INTO lab_strategy_review(tenant_id,strategy_id,version,state) VALUES($1,$2,$3,'candidate') ON CONFLICT DO NOTHING",[tenantId,id,version]);
 const row=(await tx.query('SELECT state FROM lab_strategy_review WHERE tenant_id=$1 AND strategy_id=$2 AND version=$3 FOR UPDATE',[tenantId,id,version])).rows[0];
 if(from!==undefined&&row?.state!==from)throw Error('Strategy review changed');
 if(!row||!canTransition(row.state,to))throw Error('Invalid strategy lifecycle transition');
 await tx.query('UPDATE lab_strategy_review SET state=$4 WHERE tenant_id=$1 AND strategy_id=$2 AND version=$3',[tenantId,id,version,to]);
 await tx.query('INSERT INTO lab_strategy_review_events(id,tenant_id,strategy_id,version,previous_state,next_state,actor_id,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[randomUUID(),tenantId,id,version,row.state,to,actorId,evidence]);
 return to;
 });
}
