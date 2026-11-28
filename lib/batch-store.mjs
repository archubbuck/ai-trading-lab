import {digest} from './datasets.mjs';
export async function saveBatch(db,result){
 if(!db)return null;
 const id=await digest(result);
 await db.query('INSERT INTO lab_backtest_batches(id,payload,created_at) VALUES($1,$2::jsonb,clock_timestamp()) ON CONFLICT(id) DO NOTHING',[id,JSON.stringify(result)]);
 return id;
}
export async function listBatches(db){
 if(!db)return [];
 return (await db.query("SELECT id,created_at,payload->>'status' AS status,payload->>'mode' AS mode,payload->'configuration' AS configuration FROM lab_backtest_batches ORDER BY created_at DESC,id DESC LIMIT 20")).rows;
}
