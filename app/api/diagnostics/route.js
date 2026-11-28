import {runtimeDb} from '../../../lib/db.mjs';
import {demoAuthorization} from '../../../lib/sdk.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(){
 const headers={'Cache-Control':'no-store'};
 if(process.env.LAB_LOCAL_DEMO!=='1'||!await(await demoAuthorization()).can('local-demo','backtests.run'))return Response.json({error:'Forbidden'},{status:403,headers});
 try{
 const db=runtimeDb();if(!db)return Response.json({database:'not configured'},{status:503,headers});
 // Read migration history only; do not use migration runner against pooled runtime connections.
 const r=await db.query('SELECT id,checksum FROM accelerate_migrations ORDER BY id');
 const {manifest}=await import('../../../lib/migrations.mjs');
 const {planMigrations}=await import('@accelerate/data/migrations');
 const pending=await planMigrations(manifest,r.rows);
 return Response.json({database:'connected',applied:r.rows.length,pending:pending.map(m=>m.id),alpacaConfigured:Boolean(process.env.ALPACA_API_KEY_ID&&process.env.ALPACA_API_SECRET_KEY),feed:process.env.ALPACA_DATA_FEED??'iex'},{headers,status:pending.length?503:200});
 }catch{return Response.json({error:'Database or migration integrity check failed'},{status:503,headers})}
}
