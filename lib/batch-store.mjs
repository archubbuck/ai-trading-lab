import {digest} from './datasets.mjs';
import {createPostgresProvenanceStore} from '@accelerate/data/provenance/postgres';
export const isBatchId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
export const batchModes=['independent portfolios','durable independent portfolios','shared capital','durable shared capital','catalog evaluation'];
const visibleBatch=`
 b.payload->>'mode' NOT LIKE 'workflow-%'
 AND (b.payload->>'mode'<>'durable shared capital' OR EXISTS (
  SELECT 1 FROM lab_workflow_access owner
  JOIN accelerate_workflows w ON w.id=owner.workflow_id
  WHERE owner.tenant_id=a.tenant_id AND w.id=b.payload->>'workflowId'
    AND w.state->>'status'='completed' AND w.state->'output'->>'id'=b.id
 ))
`;
export async function saveBatch(db,result,tenantId){
 if(!db)return null;
 if(!tenantId)throw Error('Tenant required');
 const id=await digest(result);
 const spec=result.experiment?.spec;
 const provenance=spec?createPostgresProvenanceStore(db,'portfolio-experiment:'+await digest(tenantId)):null;
 await db.transaction(async tx=>{
 await tx.query('INSERT INTO lab_backtest_batches(id,payload,created_at) VALUES($1,$2::jsonb,clock_timestamp()) ON CONFLICT(id) DO NOTHING',[id,JSON.stringify(result)]);
 const access=await tx.query('INSERT INTO lab_batch_access(tenant_id,batch_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,id]);
 if(provenance&&access.rowCount)await provenance.bind(tx).recordArtifact({
  id:'portfolio-experiment',version:id,sha256:id,retrievedAt:new Date().toISOString(),source:'ai-trading-lab:portfolio-experiment',
  metadata:{status:result.status,codeVersion:spec.codeVersion,configVersion:spec.configVersion,
   inputVersion:spec.datasets[0].version,experimentVersion:spec.version}
 });
 });
 return id;
}
export async function listBatches(db,tenantId){
 return (await batchPage(db,tenantId)).batches;
}
export async function batchPage(db,tenantId,{cursor=null,mode=null,status=null,limit=20}={}){
 if(!db)return {batches:[],nextCursor:null};
 const {rows}=await db.query(`
  WITH cursor_run AS (
   SELECT b.created_at,b.id
   FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id AND a.tenant_id=$1
   WHERE b.id=$2 AND ${visibleBatch}
    AND ($3::text IS NULL OR b.payload->>'mode'=$3)
    AND ($4::text IS NULL OR b.payload->>'status'=$4)
  )
  SELECT b.id,b.created_at,b.payload->>'status' AS status,b.payload->>'mode' AS mode,
   b.payload->'configuration' AS configuration
  FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id AND a.tenant_id=$1
  WHERE ${visibleBatch}
   AND ($2::text IS NULL OR (b.created_at,b.id)<(SELECT created_at,id FROM cursor_run))
   AND ($3::text IS NULL OR b.payload->>'mode'=$3)
   AND ($4::text IS NULL OR b.payload->>'status'=$4)
  ORDER BY b.created_at DESC,b.id DESC LIMIT $5
 `,[tenantId,cursor,mode,status,limit+1]);
 const batches=rows.slice(0,limit);
 return {batches,nextCursor:rows.length>limit?batches.at(-1).id:null};
}
export async function getBatch(db,tenantId,id){
 if(!db)return null;
 const {rows}=await db.query(`
  SELECT b.payload FROM lab_backtest_batches b
  JOIN lab_batch_access a ON a.batch_id=b.id AND a.tenant_id=$1
  WHERE b.id=$2 AND ${visibleBatch}
 `,[tenantId,id]);
 const artifact=rows[0]?.payload;
 if(!artifact)return null;
 if(await digest(artifact)!==id)throw Error('Saved result failed integrity verification');
 return artifact;
}

export async function getWorkflowArtifact(db,tenantId,workflowId,id,mode){
 const {rows}=await db.query(`
  SELECT b.payload FROM lab_backtest_batches b
  JOIN lab_batch_access a ON a.batch_id=b.id AND a.tenant_id=$1
  WHERE b.id=$2 AND b.payload->>'workflowId'=$3 AND b.payload->>'mode'=$4
 `,[tenantId,id,workflowId,mode]);
 const artifact=rows[0]?.payload;
 if(!artifact||await digest(artifact)!==id)throw Error('Missing or invalid workflow artifact');
 return artifact;
}
