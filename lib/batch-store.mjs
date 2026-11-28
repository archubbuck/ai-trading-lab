import {digest} from './datasets.mjs';
export async function saveBatch(db,result,tenantId){
 if(!db)return null;
 if(!tenantId)throw Error('Tenant required');
 const id=await digest(result);
 await db.transaction(async tx=>{
 await tx.query('INSERT INTO lab_backtest_batches(id,payload,created_at) VALUES($1,$2::jsonb,clock_timestamp()) ON CONFLICT(id) DO NOTHING',[id,JSON.stringify(result)]);
 await tx.query('INSERT INTO lab_batch_access(tenant_id,batch_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,id]);
 });
 return id;
}
export async function listBatches(db,tenantId){
 if(!db)return [];
 return (await db.query("SELECT b.id,b.created_at,b.payload->>'status' AS status,b.payload->>'mode' AS mode,b.payload->'configuration' AS configuration FROM lab_backtest_batches b JOIN lab_batch_access a ON a.batch_id=b.id AND a.tenant_id=$1 WHERE b.payload->>'mode'<>'workflow-asset' ORDER BY b.created_at DESC,b.id DESC LIMIT 20",[tenantId])).rows;
}
